// Generates build/icon.ico from the same mark as src/shared/icon.svg.
//
// Written by hand rather than pulling in an image library: the whole app has
// two runtime dependencies, and a build-time icon is not worth a third. Run it
// with `npm run icon` if the mark ever changes.

import { deflateSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 256;
const SAMPLES = 3; // supersampling per axis, for edges that are not jagged

// The mark, in the 32-unit grid of the SVG, scaled up.
const S = SIZE / 32;
const INK = [0x1a, 0x1a, 0x18];
const PAPER = [0xfb, 0xfb, 0xf9];
const ACCENT = [0x2f, 0x6b, 0x8f];

const BARS = [
  { x: 7, y: 9, w: 18, h: 2.6, colour: PAPER },
  { x: 7, y: 14.7, w: 18, h: 2.6, colour: PAPER },
  { x: 7, y: 20.4, w: 11, h: 2.6, colour: ACCENT },
];

/** Is (x, y) inside a rounded rectangle? */
function inRoundedRect(x, y, rx, ry, w, h, radius) {
  if (x < rx || y < ry || x > rx + w || y > ry + h) return false;

  const cx = Math.min(Math.max(x, rx + radius), rx + w - radius);
  const cy = Math.min(Math.max(y, ry + radius), ry + h - radius);

  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

/** The colour at a point, or null for transparent. */
function sample(x, y) {
  if (!inRoundedRect(x, y, 0, 0, SIZE, SIZE, 5 * S)) return null;

  for (const bar of BARS) {
    const inside = inRoundedRect(
      x, y,
      bar.x * S, bar.y * S, bar.w * S, bar.h * S,
      (bar.h / 2) * S,
    );
    if (inside) return bar.colour;
  }

  return INK;
}

function render() {
  // One filter byte (0 = none) then RGBA per pixel, per scanline.
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  let at = 0;

  for (let y = 0; y < SIZE; y += 1) {
    raw[at] = 0;
    at += 1;

    for (let x = 0; x < SIZE; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const colour = sample(
            x + (sx + 0.5) / SAMPLES,
            y + (sy + 0.5) / SAMPLES,
          );
          if (!colour) continue;

          r += colour[0];
          g += colour[1];
          b += colour[2];
          hits += 1;
        }
      }

      const total = SAMPLES * SAMPLES;
      const alpha = Math.round((hits / total) * 255);

      raw[at] = hits ? Math.round(r / hits) : 0;
      raw[at + 1] = hits ? Math.round(g / hits) : 0;
      raw[at + 2] = hits ? Math.round(b / hits) : 0;
      raw[at + 3] = alpha;
      at += 4;
    }
  }

  return raw;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);

  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));

  return Buffer.concat([length, body, crc]);
}

function toPng(raw) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header[8] = 8;  // bit depth
  header[9] = 6;  // colour type: RGBA
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A single-image .ico wrapping the PNG. Windows has read these since Vista. */
function toIco(png) {
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0); // reserved
  dir.writeUInt16LE(1, 2); // type: icon
  dir.writeUInt16LE(1, 4); // one image

  const entry = Buffer.alloc(16);
  entry[0] = 0; // width 256 is encoded as 0
  entry[1] = 0; // height likewise
  entry[2] = 0; // palette size
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4);   // colour planes
  entry.writeUInt16LE(32, 6);  // bits per pixel
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(dir.length + entry.length, 12);

  return Buffer.concat([dir, entry, png]);
}

const out = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../build/icon.ico',
);

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, toIco(toPng(render())));

console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`);
