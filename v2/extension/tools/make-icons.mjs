// Generates icons/icon{16,48,128}.png: a scout-green rounded badge with a white "S". Pure node, no deps.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// distance from point to segment
const dseg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
// "S" as a polyline in unit coordinates
const S = [[0.68, 0.30], [0.58, 0.22], [0.42, 0.22], [0.31, 0.31], [0.34, 0.43], [0.50, 0.50], [0.66, 0.57], [0.69, 0.69], [0.58, 0.78], [0.42, 0.78], [0.31, 0.70]];
function render(size) {
  const rows = [];
  const r = size * 0.22, stroke = size * 0.095;
  for (let y = 0; y < size; y++) {
    const row = [0];
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      // rounded square coverage
      const cx = Math.min(Math.max(px, r), size - r), cy = Math.min(Math.max(py, r), size - r);
      const inside = Math.hypot(px - cx, py - cy) <= r;
      let col = [0, 0, 0, 0];
      if (inside) {
        col = [0x1f, 0x7a, 0x3d, 255];
        let d = 1e9;
        for (let i = 0; i < S.length - 1; i++) d = Math.min(d, dseg(px, py, S[i][0] * size, S[i][1] * size, S[i + 1][0] * size, S[i + 1][1] * size));
        if (d <= stroke / 2) col = [255, 255, 255, 255];
      }
      row.push(...col);
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(out, { recursive: true });
for (const s of [16, 48, 128]) writeFileSync(join(out, `icon${s}.png`), render(s));
console.log('icons written');
