// The preview pack the console's server makes of a node's cache file (src/console/preview.js), read for three.js.
export type Header = { points: number; tris: number; lines: number; bounds: number[]; frame?: { index: number; of: number }; fields: { name: string; kind: string; dims: number[] }[]; notes: string[]; blocks: Record<string, { offset: number; length: number }> };

export function parsePack(buf: ArrayBuffer) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'DPV1') throw new Error('Not a Daedala preview pack.');
  const hl = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))) as Header;
  const base = 8 + hl, b = header.blocks;
  const f32 = (k: string) => (b[k] ? new Float32Array(buf.slice(base + b[k].offset, base + b[k].offset + b[k].length * 4)) : null);
  const u32 = (k: string) => (b[k] ? new Uint32Array(buf.slice(base + b[k].offset, base + b[k].offset + b[k].length * 4)) : null);
  return { header, positions: f32('positions') ?? new Float32Array(0), colors: f32('colors'), tris: u32('tris'), lines: u32('lines') };
}

