// Draws the app icons (an open book in the warm accent on the dark autumn background) as PNGs.
// No image libraries: shapes are tested per pixel with 4×4 supersampling, then PNG-encoded with zlib.
import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "icons");
mkdirSync(out, { recursive: true });
const BG = [0x17, 0x11, 0x0f], PAGE = [0xff, 0xbe, 0x75], SPINE = [0x91, 0x50, 0x27];

// Coordinates in a 0..1 square. `pad` shrinks the drawing for maskable icons (safe zone).
function colorAt(x, y, pad) {
  const u = (x - 0.5) / (1 - 2 * pad) + 0.5, v = (y - 0.5) / (1 - 2 * pad) + 0.5;
  // Two pages, each a slightly curved quadrilateral, with a gap for the spine.
  const curve = 0.035 * Math.sin(Math.PI * Math.abs(u - 0.5) / 0.32);
  const top = 0.3 + curve, bottom = 0.72 + curve * 0.6;
  const inPage = (left) => (left ? u > 0.18 && u < 0.485 : u > 0.515 && u < 0.82) && v > top && v < bottom;
  if (inPage(true) || inPage(false)) {
    // Lines of text on the pages.
    const line = (v - top) / (bottom - top);
    const rows = Math.floor(line * 7);
    const inRow = (line * 7) % 1;
    const margin = u > 0.23 && u < 0.45 || u > 0.55 && u < 0.77;
    if (rows >= 1 && rows <= 5 && inRow > 0.42 && inRow < 0.62 && margin) return SPINE;
    return PAGE;
  }
  if (u > 0.485 && u < 0.515 && v > top + 0.01 && v < bottom + 0.02) return SPINE;
  return BG;
}

function png(size, pad) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const S = 4;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const c = colorAt((x + (sx + 0.5) / S) / size, (y + (sy + 0.5) / S) / size, pad);
        acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2];
      }
      const at = y * (size * 3 + 1) + 1 + x * 3;
      for (let k = 0; k < 3; k++) raw[at + k] = Math.round(acc[k] / (S * S));
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

for (const [name, size, pad] of [["icon-192.png", 192, 0], ["icon-512.png", 512, 0], ["apple-touch-icon.png", 180, 0.04], ["maskable-512.png", 512, 0.12]]) writeFileSync(join(out, name), png(size, pad));
console.log(`Icons written to ${out}`);
