// PNG encoding and decoding with node:zlib only. RGBA8, top row first.
//
// encodePNG(rgba, width, height) -> Buffer
// decodePng(buffer) -> { width, height, data (Uint8Array RGBA) }: 8-bit grey, grey + alpha, RGB, RGBA and palette images,
//   non-interlaced (for bakes that read an asset's textures: a skin, a garment's normal map)
// resizeImage({ width, height, data }, w, h) -> the same, box-filtered (each output pixel the mean of what it covers)
//
// A PNG is a file from elsewhere (an asset's texture), so decodePng checks its size against PNG_LIMITS before anything
// is inflated or allocated, inflates no more than its header says the rows take, and refuses a malformed file (a chunk
// past the end, a missing or second header, rows missing, a filter PNG does not have, a pixel past its palette) rather
// than read past it. resizeImage makes nothing larger than PNG_LIMITS and reads only inside the image it is given.
import { deflateSync, inflateSync } from 'node:zlib';

// width and height in pixels; pixels in all (2^26: 256 MiB of RGBA)
export const PNG_LIMITS = Object.freeze({ width: 16384, height: 16384, pixels: 1 << 26 });
const sizeOk = (fn, w, h) => {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error(`${fn}: a size of ${w} x ${h} pixels`);
  if (w > PNG_LIMITS.width || h > PNG_LIMITS.height || w * h > PNG_LIMITS.pixels) throw new Error(`${fn}: ${w} x ${h} pixels is larger than PNG_LIMITS (${PNG_LIMITS.width} x ${PNG_LIMITS.height}, ${PNG_LIMITS.pixels} pixels in all)`);
};

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]), c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, c]);
}

export function encodePNG(rgba, width, height) {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height);
  const src = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; src.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
export function decodePng(input) {
  if (!(input instanceof Uint8Array)) throw new Error('decodePng: a Buffer or Uint8Array of the file');
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < 8) throw new Error('decodePng: not a PNG');
  for (let i = 0; i < 8; i++) if (buf[i] !== SIG[i]) throw new Error('decodePng: not a PNG');
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null, header = false;
  const idat = [];
  while (pos < buf.length) {
    if (pos + 12 > buf.length) throw new Error('decodePng: truncated (a chunk cut short at the end of the file)');
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    if (len > buf.length - pos - 12) throw new Error(`decodePng: truncated (a ${type} chunk of ${len} bytes reaches past the end of the file)`);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (!header && type !== 'IHDR') throw new Error(`decodePng: ${type} before the IHDR header`);
    if (type === 'IHDR') {
      if (header) throw new Error('decodePng: a second IHDR header');
      if (len !== 13) throw new Error(`decodePng: an IHDR header of ${len} bytes (13)`);
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; interlace = body[12]; header = true;
      sizeOk('decodePng', width, height);
    }
    else if (type === 'PLTE') { if (len % 3 || len > 768) throw new Error(`decodePng: a palette of ${len} bytes`); palette = body; }
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!header) throw new Error('decodePng: no IHDR header');
  if (depth !== 8) throw new Error(`decodePng: ${depth}-bit images are not read`);
  if (interlace) throw new Error('decodePng: interlaced images are not read');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype]; if (!ch) throw new Error(`decodePng: colour type ${ctype}`);
  if (ctype === 3 && !palette) throw new Error('decodePng: a palette image with no palette (PLTE)');
  const stride = width * ch, need = (stride + 1) * height;
  // the rows take `need` bytes: zlib stops there (a deflate bomb is refused as it inflates)
  let raw;
  try { raw = inflateSync(Buffer.concat(idat), { maxOutputLength: need }); }
  catch (e) { throw new Error(e?.code === 'ERR_BUFFER_TOO_LARGE' ? `decodePng: the image data inflates to more than the ${need} bytes its ${width} x ${height} pixels take` : `decodePng: the image data does not inflate (${e?.message})`); }
  if (raw.length < need) throw new Error(`decodePng: rows missing (${raw.length} bytes of image data, ${need} for ${width} x ${height} pixels): too short`);
  const out = new Uint8Array(width * height * 4), entries = ctype === 3 ? palette.length / 3 : 0;
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    if (f > 4) throw new Error(`decodePng: filter type ${f} in row ${y}`);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (ctype === 0) { out[o] = out[o + 1] = out[o + 2] = cur[x]; out[o + 3] = 255; }
      else if (ctype === 4) { out[o] = out[o + 1] = out[o + 2] = cur[x * 2]; out[o + 3] = cur[x * 2 + 1]; }
      else if (ctype === 2) { out[o] = cur[x * 3]; out[o + 1] = cur[x * 3 + 1]; out[o + 2] = cur[x * 3 + 2]; out[o + 3] = 255; }
      else if (ctype === 6) { out[o] = cur[x * 4]; out[o + 1] = cur[x * 4 + 1]; out[o + 2] = cur[x * 4 + 2]; out[o + 3] = cur[x * 4 + 3]; }
      else {
        const k = cur[x];
        if (k >= entries) throw new Error(`decodePng: a pixel names palette entry ${k} of ${entries}`);
        out[o] = palette[k * 3]; out[o + 1] = palette[k * 3 + 1]; out[o + 2] = palette[k * 3 + 2]; out[o + 3] = trns && k < trns.length ? trns[k] : 255;
      }
    }
    [prev, cur] = [cur, prev];
  }
  return { width, height, data: out };
}

export function resizeImage(img, w, h) {
  const { width: W, height: H, data } = img ?? {};
  sizeOk('resizeImage', w, h);
  // (the image given is held to the same limits as one decoded, and its data is bytes)
  sizeOk('resizeImage', W, H);
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) throw new Error(`resizeImage: the image's data must be a Uint8Array, got ${data?.constructor?.name ?? typeof data}`);
  if (data.length < W * H * 4) throw new Error(`resizeImage: the image's data holds ${data.length} bytes, fewer than its ${W} x ${H} RGBA pixels take`);
  const out = new Uint8Array(w * h * 4), sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const o = (yy * W + xx) * 4; r += data[o]; g += data[o + 1]; b += data[o + 2]; a += data[o + 3]; n++; }
      const o = (y * w + x) * 4; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return { width: w, height: h, data: out };
}
