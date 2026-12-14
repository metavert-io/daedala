// A project's thumbnail: a picture the project provides, declared in daedala.json, so a project someone downloads shows
// its own face in the console and in listings. Daedala never renders one on its own.
//
//   "thumbnail": "thumbnail.jpg"                       a path inside the project, or
//   "thumbnail": { "src": "thumbnail.jpg", "alt": "The cove at dusk, the pier and the dinghy" }
//
// JPEG, PNG or WebP; 1280 x 720 (16:9) is the size to aim for. The manifest check refuses a path outside the project or
// another kind of file; whether the file is there, is really an image and has a sensible size are warnings (project show,
// doctor), never errors. `daedala project thumbnail --from-page` takes one from the project's page when asked to.
import { realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { isInside, readPlainRange, realish } from './confine.js';
import { runBox } from './context.js';

export const THUMB_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
export const THUMB_SIZE = { width: 1280, height: 720 };
const MAX_BYTES = 5e6;

// the field's shape: { src, alt } (a string is its src), or null when the manifest has none
export function thumbnailSpec(m) {
  const t = m?.thumbnail;
  if (t === undefined || t === null) return null;
  return typeof t === 'string' ? { src: t, alt: null } : { src: t.src, alt: t.alt ?? null };
}

// problems with the field itself (for validateManifest): [{ path, message }]
export function thumbnailShapeProblems(t) {
  const out = [], bad = (path, message) => out.push({ path, message });
  if (t === undefined) return out;
  const src = typeof t === 'string' ? t : t && typeof t === 'object' && !Array.isArray(t) ? t.src : undefined;
  if (typeof t !== 'string' && !(t && typeof t === 'object' && !Array.isArray(t))) return [{ path: 'thumbnail', message: 'thumbnail must be a path ("thumbnail.jpg") or { "src": "thumbnail.jpg", "alt": "..." }' }];
  if (typeof t === 'object') {
    for (const k of Object.keys(t)) if (!['src', 'alt'].includes(k)) bad(`thumbnail.${k}`, `unknown field '${k}' in thumbnail (fields: src, alt)`);
    if (t.alt !== undefined && typeof t.alt !== 'string') bad('thumbnail.alt', 'thumbnail.alt must be a string: what the picture shows');
  }
  if (typeof src !== 'string' || !src.trim()) bad(typeof t === 'string' ? 'thumbnail' : 'thumbnail.src', 'the thumbnail needs src: a path inside the project');
  else {
    if (isAbsolute(src) || src.split(/[\\/]/).includes('..')) bad(typeof t === 'string' ? 'thumbnail' : 'thumbnail.src', `thumbnail '${src}' must stay inside the project (no leading / or ..)`);
    if (!THUMB_EXT.includes(extname(src).toLowerCase())) bad(typeof t === 'string' ? 'thumbnail' : 'thumbnail.src', `thumbnail '${src}' must be a .jpg, .png or .webp picture`);
  }
  return out;
}

// format, width and height from an image file's first bytes: { format, width, height } or null when it is not one
// (file: a real path the caller checked; read as a plain file, never a link, a pipe or a device: confine.js)
export function imageInfo(file) {
  let buf;
  try { buf = readPlainRange(file, { bytes: 256 * 1024, what: 'The thumbnail', real: true }).buf; } catch { return null; }
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const mk = buf[i + 1];
      if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(mk)) return { format: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return { format: 'jpeg', width: null, height: null };
  }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const c = buf.toString('ascii', 12, 16);
    if (c === 'VP8 ') return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (c === 'VP8L') { const b = buf.subarray(21, 25); return { format: 'webp', width: 1 + (((b[1] & 0x3f) << 8) | b[0]), height: 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6)) }; }
    if (c === 'VP8X') return { format: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    return { format: 'webp', width: null, height: null };
  }
  return null;
}

// Everything about a project's thumbnail now: { src, alt, file, exists, format, width, height, bytes, mtime, warnings },
// or null when the manifest declares none. file is null when the path leaves the project. Inside an MCP root (context.js
// runBox), the picture of a project outside it is not looked at: file null, and a warning that says why.
export function thumbnailInfo(root, manifest) {
  const spec = thumbnailSpec(manifest);
  if (!spec || typeof spec.src !== 'string') return null;
  const warnings = [], abs = resolve(root, spec.src), box = runBox();
  const unseen = why => { warnings.push(why); return { src: spec.src, alt: spec.alt, file: null, exists: false, format: null, width: null, height: null, bytes: null, mtime: null, warnings }; };
  const boxed = p => { try { return isInside(box, realish(p)); } catch { return false; } };
  if (box && !boxed(root)) return unseen(`the project is outside this MCP server's root (${box}): its thumbnail is not looked at`);
  let real = abs, inside = abs.startsWith(resolve(root) + sep);
  try { real = realpathSync.native(abs); inside = real.startsWith(realpathSync.native(root) + sep); } catch { /* missing: checked below */ }
  if (box && inside && !boxed(real)) return unseen(`the thumbnail ${spec.src} is outside this MCP server's root (${box})`);
  const info = { src: spec.src, alt: spec.alt, file: inside ? real : null, exists: false, format: null, width: null, height: null, bytes: null, mtime: null, warnings };
  if (!inside) { warnings.push(`the thumbnail ${spec.src} is outside the project`); return info; }
  let st = null;
  try { st = statSync(real); } catch { /* missing */ }
  if (!st || !st.isFile()) { warnings.push(`the thumbnail ${spec.src} is missing: add the picture (${THUMB_SIZE.width} x ${THUMB_SIZE.height}, JPEG, PNG or WebP), or take one from the page with \`daedala project thumbnail --from-page\``); return info; }
  Object.assign(info, { exists: true, bytes: st.size, mtime: st.mtimeMs });
  const img = imageInfo(real);
  if (!img) { warnings.push(`the thumbnail ${spec.src} is not a JPEG, PNG or WebP picture`); return info; }
  Object.assign(info, img);
  const want = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' }[extname(spec.src).toLowerCase()];
  if (want && want !== img.format) warnings.push(`the thumbnail ${spec.src} is a ${img.format.toUpperCase()} picture with a .${extname(spec.src).slice(1)} name`);
  if (st.size > MAX_BYTES) warnings.push(`the thumbnail is ${(st.size / 1e6).toFixed(1)} MB: keep it under ${MAX_BYTES / 1e6} MB (${THUMB_SIZE.width} x ${THUMB_SIZE.height} is plenty)`);
  if (img.width && img.height) {
    if (img.width < 320 || img.height < 180) warnings.push(`the thumbnail is only ${img.width} x ${img.height}: aim for ${THUMB_SIZE.width} x ${THUMB_SIZE.height}`);
    else if (img.width > 4096 || img.height > 4096) warnings.push(`the thumbnail is ${img.width} x ${img.height}: ${THUMB_SIZE.width} x ${THUMB_SIZE.height} is plenty`);
    const r = img.width / img.height;
    if (r < 1.2 || r > 2.4) warnings.push(`the thumbnail is ${img.width} x ${img.height}; cards show it at 16:9, so it will be cropped`);
  }
  if (!spec.alt) warnings.push('the thumbnail has no alt text: add "alt" (what the picture shows) for people who cannot see it');
  return info;
}

export const THUMB_TYPES = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

