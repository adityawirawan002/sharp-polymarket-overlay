#!/usr/bin/env node
/**
 * Pure Node zero-dependency PNG generator for Sharp Polymarket Overlay icons
 * (16x16, 48x48, 128x128). Dark #0B0D10 rounded badge with #A3E635 lime radar mark.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = join(root, "icons");

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0))
  ]);
}

function blendPixel(buf, idx, r, g, b, a) {
  const alpha = Math.max(0, Math.min(1, a));
  const dstA = buf[idx + 3] / 255;
  const outA = alpha + dstA * (1 - alpha);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * alpha + buf[idx] * dstA * (1 - alpha)) / outA);
  buf[idx + 1] = Math.round((g * alpha + buf[idx + 1] * dstA * (1 - alpha)) / outA);
  buf[idx + 2] = Math.round((b * alpha + buf[idx + 2] * dstA * (1 - alpha)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderSharpIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.22;
  const pad = size * 0.04;
  const borderW = Math.max(1, size * 0.045);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Signed distance to rounded rectangle
      const qx = Math.abs(x - cx) - (size / 2 - pad - radius);
      const qy = Math.abs(y - cy) - (size / 2 - pad - radius);
      const distRect =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        radius;

      if (distRect <= 0.5) {
        const cov = Math.max(0, Math.min(1, 0.5 - distRect));
        // Dark background #0B0D10
        blendPixel(rgba, idx, 11, 13, 16, cov);
        // Subtle outer border #27303C
        if (distRect > -borderW) {
          blendPixel(rgba, idx, 39, 48, 60, cov * 0.9);
        }

        const dx = x - cx;
        const dy = y - cy;
        const d = Math.hypot(dx, dy);

        // Outer lime radar ring (#A3E635 = 163, 230, 53)
        const rOuter = size * 0.34;
        const ringW = Math.max(0.9, size * 0.065);
        const outerDiff = Math.abs(d - rOuter);
        if (outerDiff < ringW) {
          const a = Math.max(0, Math.min(1, (ringW - outerDiff) / (ringW * 0.65)));
          blendPixel(rgba, idx, 163, 230, 53, a * 0.95);
        }

        // Radar sweep wedge (upper-right quadrant)
        const angle = Math.atan2(dy, dx);
        if (d <= rOuter && angle >= -Math.PI * 0.45 && angle <= -Math.PI * 0.05) {
          blendPixel(rgba, idx, 163, 230, 53, 0.24);
        }

        // Crisp radar needle toward top-right (-45 deg)
        const nx = Math.cos(-Math.PI * 0.25);
        const ny = Math.sin(-Math.PI * 0.25);
        const proj = dx * nx + dy * ny;
        const perp = Math.abs(dx * -ny + dy * nx);
        const needleW = Math.max(0.75, size * 0.045);
        if (proj >= 0 && proj <= rOuter && perp <= needleW) {
          blendPixel(rgba, idx, 190, 242, 100, 0.95);
        }

        // Center lime pulse dot
        const dotR = Math.max(1.5, size * 0.11);
        if (d <= dotR + 0.6) {
          const a = Math.max(0, Math.min(1, dotR + 0.6 - d));
          blendPixel(rgba, idx, 163, 230, 53, a);
        }
      }
    }
  }
  return encodePngRgba(size, size, rgba);
}

await mkdir(iconsDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const png = renderSharpIcon(size);
  const outPath = join(iconsDir, `icon-${size}.png`);
  await writeFile(outPath, png);
  console.log(`generated icons/icon-${size}.png (${png.length} B)`);
}
