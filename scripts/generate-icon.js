const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Pure-Node PNG encoder with CRC32
function makeCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = makeCrcTable();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function roundedRectSdf(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - (halfW - r);
  const dy = Math.abs(y - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? clamp((wx * vx + wy * vy) / len2, 0, 1) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function blendPixel(buf, idx, r, g, b, a) {
  const sa = clamp(a, 0, 1);
  if (sa <= 0) return;
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * sa + buf[idx] * da * (1 - sa)) / outA);
  buf[idx + 1] = Math.round((g * sa + buf[idx + 1] * da * (1 - sa)) / outA);
  buf[idx + 2] = Math.round((b * sa + buf[idx + 2] * da * (1 - sa)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function generateIcon(size = 64) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const half = size * 0.46;
  const radius = size * 0.22;

  // Checkmark geometry (normalized to 64x64)
  const s = size / 64;
  const c1 = [20.5 * s, 38.5 * s];
  const c2 = [28.5 * s, 46.5 * s];
  const c3 = [44.5 * s, 29.0 * s];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const sdf = roundedRectSdf(x, y, cx, cy, half, half, radius);
      const mask = clamp(0.5 - sdf, 0, 1);
      if (mask <= 0) continue;

      // Diagonal indigo (#4f46e5) -> cyan (#06b6d4) gradient
      const t = clamp((x / (size - 1)) * 0.55 + (y / (size - 1)) * 0.45, 0, 1);
      const bgR = Math.round(79 * (1 - t) + 6 * t);
      const bgG = Math.round(70 * (1 - t) + 182 * t);
      const bgB = Math.round(229 * (1 - t) + 212 * t);

      blendPixel(rgba, idx, bgR, bgG, bgB, mask);

      // Subtle translucent calendar header bar across top
      const headerBottom = 20.5 * s;
      if (y < headerBottom + 1) {
        const headerAlpha = clamp(headerBottom - y + 0.5, 0, 1) * 0.24 * mask;
        blendPixel(rgba, idx, 255, 255, 255, headerAlpha);
      }

      // Crisp inner subtle border glow
      const borderAlpha = clamp(1 - Math.abs(sdf + 1.0), 0, 1) * 0.22 * mask;
      if (borderAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, borderAlpha);
      }

      // Two binding dots in calendar header
      const dLeft = Math.hypot(x - 21 * s, y - 12.5 * s);
      const dRight = Math.hypot(x - 43 * s, y - 12.5 * s);
      const dotAlpha = Math.max(clamp(3.3 * s - dLeft + 0.5, 0, 1), clamp(3.3 * s - dRight + 0.5, 0, 1));
      if (dotAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, dotAlpha * 0.92 * mask);
      }

      // Crisp white checkmark
      const dSeg1 = distToSegment(x, y, c1[0], c1[1], c2[0], c2[1]);
      const dSeg2 = distToSegment(x, y, c2[0], c2[1], c3[0], c3[1]);
      const dCheck = Math.min(dSeg1, dSeg2);
      const strokeRadius = 3.1 * s;
      const checkAlpha = clamp(strokeRadius - dCheck + 0.5, 0, 1);
      if (checkAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, checkAlpha * mask);
      }
    }
  }

  return encodePng(size, size, rgba);
}

function wrapPngInIco(pngBuf, size = 64) {
  // Standard 22-byte Windows ICO header wrapping a single PNG image
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);          // reserved
  header.writeUInt16LE(1, 2);          // type = 1 (ICO)
  header.writeUInt16LE(1, 4);          // image count = 1
  header[6] = size >= 256 ? 0 : size;  // width
  header[7] = size >= 256 ? 0 : size;  // height
  header[8] = 0;                       // colorCount
  header[9] = 0;                       // reserved
  header.writeUInt16LE(1, 10);         // planes
  header.writeUInt16LE(32, 12);        // bitCount
  header.writeUInt32LE(pngBuf.length, 14); // bytesInRes
  header.writeUInt32LE(22, 18);        // imageOffset
  return Buffer.concat([header, pngBuf]);
}

const outPath = path.join(__dirname, '..', 'assets', 'icon.png');
const icoPath = path.join(__dirname, '..', 'assets', 'icon.ico');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const png = generateIcon(64);
const ico = wrapPngInIco(png, 64);
fs.writeFileSync(outPath, png);
fs.writeFileSync(icoPath, ico);
console.log(`Generated ${outPath} (${png.length} bytes)`);
console.log(`Generated ${icoPath} (${ico.length} bytes)`);
