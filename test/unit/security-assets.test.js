// Asset files from elsewhere (a PNG texture, MakeHuman's proxies) are parsed within bounds: a PNG's size is checked
// against PNG_LIMITS before anything is inflated or allocated, it inflates to no more than its header says, and a
// malformed one is refused rather than read past its chunks, its rows or its palette; a resize stays inside the image it
// is given; a proxy's deleted vertices cannot make the reader loop or allocate without bound. Each test here failed
// before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { encodePNG, decodePng, resizeImage, PNG_LIMITS } from '../../src/host/png.js';
import { parseProxy, MAKEHUMAN_LIMITS } from '../../src/character/makehuman.js';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const chunk = (type, data = Buffer.alloc(0)) => {
  const len = Buffer.alloc(4), c = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  len.writeUInt32BE(data.length); c.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = (w, h, ctype = 6, depth = 8, size = 13) => {
  const b = Buffer.alloc(Math.max(13, size)); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = depth; b[9] = ctype;
  return chunk('IHDR', b.subarray(0, size));
};
// a PNG from its parts: the header, the rows as stored (each a filter byte and its bytes), more chunks before IDAT
const png = ({ w, h, ctype = 6, rows, before = [], size = 13, idat = null }) =>
  Buffer.concat([SIG, ihdr(w, h, ctype, 8, size), ...before, chunk('IDAT', idat ?? deflateSync(rows)), chunk('IEND')]);
const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && /^decodePng|^resizeImage|^parseProxy/.test(e.message) && re.test(e.message), 'refused with its own message');

test('png: an image wider, taller or larger than PNG_LIMITS is refused before anything is inflated or allocated', () => {
  const wide = PNG_LIMITS.width + 1;
  refused(() => decodePng(encodePNG(new Uint8Array(wide * 4), wide, 1)), /PNG_LIMITS/);
  const tall = PNG_LIMITS.height + 1;
  refused(() => decodePng(encodePNG(new Uint8Array(tall * 4), 1, tall)), /PNG_LIMITS/);
  // a header that claims a picture of ten billion pixels over a few bytes of data
  refused(() => decodePng(png({ w: 100000, h: 100000, rows: Buffer.alloc(5) })), /PNG_LIMITS/);
  // within each side's limit but more pixels than all of them together may have
  const side = Math.ceil(Math.sqrt(PNG_LIMITS.pixels + 1));
  assert.ok(side <= PNG_LIMITS.width && side * side > PNG_LIMITS.pixels);
  refused(() => decodePng(png({ w: side, h: side, rows: Buffer.alloc(5) })), /PNG_LIMITS/);
  refused(() => decodePng(png({ w: 0, h: 4, rows: Buffer.alloc(4) })), /size/);
});

test('png: image data that inflates to more than its header says is refused as it inflates (a deflate bomb)', () => {
  // a 1 x 1 picture whose IDAT unpacks to 64 MiB
  const bomb = png({ w: 1, h: 1, idat: deflateSync(Buffer.alloc(64 << 20)) });
  assert.ok(bomb.length < 200000);
  refused(() => decodePng(bomb), /more than|inflate/);
});

test('png: a malformed file is refused, never read past its chunks, rows or palette', () => {
  const good = encodePNG(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), 2, 2);
  assert.deepEqual(Array.from(decodePng(good).data).slice(0, 4), [1, 2, 3, 4]);
  // a chunk whose length reaches past the end of the file; a file cut inside a chunk's header
  const noEnd = good.subarray(0, good.length - 12), header = Buffer.alloc(8); header.writeUInt32BE(1000, 0); header.write('tEXt', 4, 'latin1');
  refused(() => decodePng(Buffer.concat([noEnd, header, Buffer.alloc(4)])), /truncated/);
  refused(() => decodePng(Buffer.concat([noEnd, Buffer.from([0, 0, 1])])), /truncated/);
  // rows missing: a 2 x 2 picture with one row of data
  refused(() => decodePng(png({ w: 2, h: 2, rows: Buffer.alloc(9) })), /rows|short/);
  // a filter type PNG does not have
  refused(() => decodePng(png({ w: 1, h: 1, rows: Buffer.from([5, 1, 2, 3, 4]) })), /filter/);
  // a palette image whose pixel names an entry past its palette, and one with no palette at all
  refused(() => decodePng(png({ w: 1, h: 1, ctype: 3, before: [chunk('PLTE', Buffer.from([9, 9, 9]))], rows: Buffer.from([0, 5]) })), /palette/);
  refused(() => decodePng(png({ w: 1, h: 1, ctype: 3, rows: Buffer.from([0, 0]) })), /palette/);
  refused(() => decodePng(png({ w: 1, h: 1, ctype: 3, before: [chunk('PLTE', Buffer.from([9, 9]))], rows: Buffer.from([0, 0]) })), /palette/);
  // a header of the wrong length, a second header, image data before the header
  refused(() => decodePng(png({ w: 1, h: 1, size: 12, rows: Buffer.from([0, 1, 2, 3, 4]) })), /IHDR/);
  refused(() => decodePng(png({ w: 1, h: 1, before: [ihdr(1, 1)], rows: Buffer.from([0, 1, 2, 3, 4]) })), /IHDR/);
  refused(() => decodePng(Buffer.concat([SIG, chunk('IDAT', deflateSync(Buffer.from([0, 1, 2, 3, 4]))), ihdr(1, 1), chunk('IEND')])), /IHDR/);
  refused(() => decodePng(Buffer.concat([SIG, chunk('IEND')])), /IHDR/);
  // a palette image within its palette still reads, from a Uint8Array as well as a Buffer
  const pal = png({ w: 2, h: 1, ctype: 3, before: [chunk('PLTE', Buffer.from([10, 20, 30, 40, 50, 60])), chunk('tRNS', Buffer.from([128]))], rows: Buffer.from([0, 1, 0]) });
  assert.deepEqual(Array.from(decodePng(new Uint8Array(pal)).data), [40, 50, 60, 255, 10, 20, 30, 128]);
});

test('png: a resize stays inside the image it is given and makes no picture larger than PNG_LIMITS', () => {
  const img = { width: 2, height: 2, data: new Uint8Array(16).fill(200) };
  refused(() => resizeImage(img, PNG_LIMITS.width + 1, 1), /PNG_LIMITS/);
  refused(() => resizeImage(img, 1, PNG_LIMITS.height + 1), /PNG_LIMITS/);
  refused(() => resizeImage(img, 0, 1), /size/);
  refused(() => resizeImage(img, 1.5, 1), /size/);
  // data shorter than the image says: refused, not read past (each pixel would be the mean of what is not there)
  refused(() => resizeImage({ width: 4, height: 4, data: new Uint8Array(16) }, 2, 2), /data/);
  assert.deepEqual(Array.from(resizeImage(img, 1, 1).data), [200, 200, 200, 200]);
});

test("makehuman: a proxy's deleted vertices cannot make the reader loop or allocate without bound", () => {
  // a range past every mesh MakeHuman has is refused before it is walked
  refused(() => parseProxy(`name x\ndelete_verts\n0 - ${MAKEHUMAN_LIMITS.vertices * 3}\n`), /MAKEHUMAN_LIMITS/);
  refused(() => parseProxy(`name x\ndelete_verts\n0 - 1000000000000000\n`), /MAKEHUMAN_LIMITS/);
  refused(() => parseProxy(`name x\ndelete_verts\n${MAKEHUMAN_LIMITS.vertices}\n`), /MAKEHUMAN_LIMITS/);
  refused(() => parseProxy(`name x\ndelete_verts\n3 4.5\n`), /vertex/);
  // a large range within the limit reads (the mask's size found without spreading every index into one call)
  const p = parseProxy('name x\ndelete_verts\n0 - 199999 250000\n');
  assert.equal(p.deleteVerts.length, 250001);
  assert.equal(p.deleteVerts[199999], 1); assert.equal(p.deleteVerts[200000], 0); assert.equal(p.deleteVerts[250000], 1);
});
