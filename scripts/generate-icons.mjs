import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUT_DIR = join(process.cwd(), 'public', 'icons');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter none
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', deflateSync(raw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedBoxSdf(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - (halfW - radius);
  const qy = Math.abs(py - cy) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function blendColor(base, fg, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  return [
    base[0] * (1 - a) + fg[0] * a,
    base[1] * (1 - a) + fg[1] * a,
    base[2] * (1 - a) + fg[2] * a,
  ];
}

function pointInPolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToPolygon(px, py, pts) {
  let minD = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const x1 = pts[j][0];
    const y1 = pts[j][1];
    const x2 = pts[i][0];
    const y2 = pts[i][1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    if (d < minD) minD = d;
  }
  return pointInPolygon(px, py, pts) ? -minD : minD;
}

function sdfCoverage(sdf, aaWidth = 1) {
  return Math.max(0, Math.min(1, 0.5 - sdf / aaWidth));
}

function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 64;
  const aa = 1 / scale;

  const sparkPts = [
    [43, 35.5],
    [44.9, 40.1],
    [49.5, 42],
    [44.9, 43.9],
    [43, 48.5],
    [41.1, 43.9],
    [36.5, 42],
    [41.1, 40.1],
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Work in canonical 64x64 viewBox space
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;

      const bgSdf = roundedBoxSdf(px, py, 32, 32, 30, 30, 16);
      const bgAlpha = sdfCoverage(bgSdf, aa);
      const idx = (y * size + x) * 4;

      if (bgAlpha <= 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      // Vibrant Orange gradient: #C2410C -> #F97316
      const t = Math.max(0, Math.min(1, (px + py - 14) / 100));
      let color = [
        194 * (1 - t) + 249 * t,
        65 * (1 - t) + 115 * t,
        12 * (1 - t) + 22 * t,
      ];

      // White CV card (x: 15..41, y: 13..47, rx: 5)
      const docSdf = roundedBoxSdf(px, py, 28, 30, 13, 17, 5);
      color = blendColor(color, [255, 255, 255], sdfCoverage(docSdf, aa));

      // Three horizontal orange skill lines inside the CV card
      const l1 = roundedBoxSdf(px, py, 27.5, 21.6, 7.5, 1.6, 1.5);
      color = blendColor(color, [234, 88, 12], sdfCoverage(l1, aa));

      const l2 = roundedBoxSdf(px, py, 26, 28, 6, 1.5, 1.4);
      color = blendColor(color, [251, 146, 60], sdfCoverage(l2, aa));

      const l3 = roundedBoxSdf(px, py, 24.5, 34.5, 4.5, 1.5, 1.4);
      color = blendColor(color, [253, 186, 116], sdfCoverage(l3, aa));

      // Overlapping Match Lens halo (#C2410C)
      const distLens = Math.hypot(px - 43, py - 42);
      const haloSdf = distLens - 12.5;
      color = blendColor(color, [194, 65, 12], sdfCoverage(haloSdf, aa));

      // Lens outer white ring + inner vibrant orange disc
      const outerRingSdf = distLens - 11.6;
      color = blendColor(color, [255, 255, 255], sdfCoverage(outerRingSdf, aa));

      const innerLensSdf = distLens - 8.8;
      color = blendColor(color, [234, 88, 12], sdfCoverage(innerLensSdf, aa));

      // Crisp 4-point white AI spark inside lens
      const sparkSdf = distToPolygon(px, py, sparkPts);
      color = blendColor(color, [255, 255, 255], sdfCoverage(sparkSdf, aa));

      rgba[idx] = Math.round(color[0]);
      rgba[idx + 1] = Math.round(color[1]);
      rgba[idx + 2] = Math.round(color[2]);
      rgba[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = drawIcon(size);
  writeFileSync(join(OUT_DIR, `icon-${size}.png`), png);
}
console.log(`Generated ${SIZES.length} icons in ${OUT_DIR}`);
