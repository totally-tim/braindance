#!/usr/bin/env node
// Converts external depth sources (depth image directories, paired RGB+depth videos via ffmpeg,
// or a procedural multi-object 3D demo scene) into a valid `.knct` capture (format 1) readable
// by `server/capture.js`.
//
// Usage:
//   node tools/import-depth.mjs <out.knct> --demo [--frames 60] [--fps 30] [--quality 82] [--force]
//   node tools/import-depth.mjs <out.knct> --depth-dir DIR [--color-dir DIR] [options]
//   node tools/import-depth.mjs <out.knct> --video COLOR.mp4 --depth-video DEPTH.mp4 [options]

import { spawnSync } from 'node:child_process';
import {
  createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeMessage, MAGIC, MAX_PAYLOAD_BYTES, TYPE_FRAME, TYPE_HELLO,
} from '../server/protocol.js';
import { CAPTURE_FORMAT, DEPTH_H, DEPTH_W } from '../web/format.js';

const DEFAULT_FX = 366.031494;
const DEFAULT_FY = 366.031494;
const DEFAULT_CX = 257.775909;
const DEFAULT_CY = 206.784195;
const STAMP_ORIGIN = 900_000_000;

// ---- Minimal pure-JS baseline 4:4:4 JPEG encoder (same Annex K tables as tools/make-sample.mjs) ----

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const QUANT_BASE = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const DC_BITS = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function huffTable(bits, values) {
  const table = new Map();
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len]; i++) table.set(values[k++], [len, code++]);
    code <<= 1;
  }
  return table;
}
const DC_TABLE = huffTable(DC_BITS, DC_VALS);
const AC_TABLE = huffTable(AC_BITS, AC_VALS);

function quantAt(quality) {
  const q = Math.max(1, Math.min(100, quality));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  return QUANT_BASE.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.acc = 0;
    this.bits = 0;
  }

  write(length, value) {
    for (let i = length - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      this.bits++;
      if (this.bits === 8) {
        this.bytes.push(this.acc & 0xff);
        if ((this.acc & 0xff) === 0xff) this.bytes.push(0x00);
        this.acc = 0;
        this.bits = 0;
      }
    }
  }

  flush() {
    while (this.bits) this.write(1, 1);
  }
}

function magnitude(v) {
  const a = Math.abs(v);
  let size = 0;
  while (size < 16 && a >= (1 << size)) size++;
  return [size, v < 0 ? v + (1 << size) - 1 : v];
}

const COS = (() => {
  const t = new Float64Array(64);
  for (let u = 0; u < 8; u++) {
    for (let x = 0; x < 8; x++) t[u * 8 + x] = Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
  return t;
})();

function fdct(block, out) {
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) sum += block[y * 8 + x] * COS[u * 8 + x] * COS[v * 8 + y];
      }
      const cu = u === 0 ? Math.SQRT1_2 : 1;
      const cv = v === 0 ? Math.SQRT1_2 : 1;
      out[v * 8 + u] = 0.25 * cu * cv * sum;
    }
  }
}

/** Encodes a packed RGB8 image into a baseline JFIF JPEG buffer. */
export function encodeBaselineJpeg(rgb, width, height, quality = 82) {
  const quant = quantAt(quality);
  const out = [];
  const u8 = (b) => out.push(b & 0xff);
  const u16 = (v) => { out.push((v >> 8) & 0xff, v & 0xff); };
  const marker = (m) => { u8(0xff); u8(m); };

  marker(0xd8);
  marker(0xe0); u16(16);
  u8(0x4a); u8(0x46); u8(0x49); u8(0x46); u8(0x00);
  u8(1); u8(1); u8(0); u16(1); u16(1); u8(0); u8(0);

  marker(0xdb); u16(67); u8(0);
  for (let i = 0; i < 64; i++) u8(quant[ZIGZAG[i]]);

  marker(0xc0); u16(17); u8(8);
  u16(height); u16(width); u8(3);
  for (let c = 1; c <= 3; c++) { u8(c); u8(0x11); u8(0); }

  marker(0xc4); u16(2 + 1 + 16 + DC_VALS.length); u8(0x00);
  for (let i = 1; i <= 16; i++) u8(DC_BITS[i]);
  for (const v of DC_VALS) u8(v);
  marker(0xc4); u16(2 + 1 + 16 + AC_VALS.length); u8(0x10);
  for (let i = 1; i <= 16; i++) u8(AC_BITS[i]);
  for (const v of AC_VALS) u8(v);

  marker(0xda); u16(12); u8(3);
  for (let c = 1; c <= 3; c++) { u8(c); u8(0x00); }
  u8(0); u8(63); u8(0);

  const pixels = width * height;
  const planes = [new Float64Array(pixels), new Float64Array(pixels), new Float64Array(pixels)];
  for (let i = 0; i < pixels; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    planes[0][i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    planes[1][i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    planes[2][i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }

  const bw = new BitWriter();
  const block = new Float64Array(64);
  const coef = new Float64Array(64);
  const prevDc = [0, 0, 0];
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let c = 0; c < 3; c++) {
        const plane = planes[c];
        for (let y = 0; y < 8; y++) {
          const sy = Math.min(height - 1, by + y);
          for (let x = 0; x < 8; x++) {
            const sx = Math.min(width - 1, bx + x);
            block[y * 8 + x] = plane[sy * width + sx];
          }
        }
        fdct(block, coef);
        const q = new Int32Array(64);
        for (let i = 0; i < 64; i++) q[i] = Math.round(coef[ZIGZAG[i]] / quant[ZIGZAG[i]]);

        const diff = q[0] - prevDc[c];
        prevDc[c] = q[0];
        const [dcSize, dcBits] = magnitude(diff);
        const [dcLen, dcCode] = DC_TABLE.get(dcSize);
        bw.write(dcLen, dcCode);
        if (dcSize) bw.write(dcSize, dcBits);

        let run = 0;
        for (let i = 1; i < 64; i++) {
          if (q[i] === 0) { run++; continue; }
          while (run > 15) {
            const [l, cc] = AC_TABLE.get(0xf0);
            bw.write(l, cc);
            run -= 16;
          }
          const [size, bits] = magnitude(q[i]);
          const [len, code] = AC_TABLE.get((run << 4) | size);
          bw.write(len, code);
          bw.write(size, bits);
          run = 0;
        }
        if (run > 0) {
          const [l, cc] = AC_TABLE.get(0x00);
          bw.write(l, cc);
        }
      }
    }
  }
  bw.flush();
  return Buffer.concat([Buffer.from(out), Buffer.from(bw.bytes), Buffer.from([0xff, 0xd9])]);
}

// ---- Depth parsers and resampling ----

function readPnmHeader(buf) {
  let pos = 0;
  const tokens = [];
  const isWs = (b) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
  while (tokens.length < 4 && pos < buf.length) {
    while (pos < buf.length && isWs(buf[pos])) pos++;
    if (pos < buf.length && buf[pos] === 0x23) { // '#' comment
      while (pos < buf.length && buf[pos] !== 0x0a) pos++;
      continue;
    }
    const start = pos;
    while (pos < buf.length && !isWs(buf[pos]) && buf[pos] !== 0x23) pos++;
    if (pos > start) tokens.push(buf.subarray(start, pos).toString('ascii'));
  }
  // Single whitespace separator after maxval before binary raster in P5/P6.
  if (pos < buf.length && isWs(buf[pos])) pos++;
  if (tokens.length < 4) throw new Error('truncated PNM header');
  return {
    magic: tokens[0],
    width: Number.parseInt(tokens[1], 10),
    height: Number.parseInt(tokens[2], 10),
    maxval: Number.parseInt(tokens[3], 10),
    dataOffset: pos,
  };
}

/** Parses binary P5 (8-bit or 16-bit big-endian) or ASCII P2 PGM depth images into Uint16Array. */
export function parsePgm(buf, { minDepth = 400, maxDepth = 5000, depthScale = 1, invertDepth = false } = {}) {
  const hdr = readPnmHeader(buf);
  if (hdr.magic !== 'P5' && hdr.magic !== 'P2') {
    throw new Error(`expected PGM magic P5 or P2, got ${hdr.magic}`);
  }
  const { width, height, maxval, dataOffset } = hdr;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`invalid PGM dimensions ${width}x${height}`);
  }
  const count = width * height;
  const out = new Uint16Array(count);
  const mapNorm = (raw) => {
    if (raw <= 0) return 0;
    const t = Math.min(1, Math.max(0, raw / maxval));
    const u = invertDepth ? 1 - t : t;
    return Math.min(65535, Math.max(1, Math.round(minDepth + u * (maxDepth - minDepth))));
  };

  if (hdr.magic === 'P2') {
    const nums = buf.subarray(dataOffset).toString('ascii').trim().split(/\s+/);
    if (nums.length < count) throw new Error(`P2 PGM has ${nums.length} samples, expected ${count}`);
    for (let i = 0; i < count; i++) {
      const v = Number.parseInt(nums[i], 10);
      if (v <= 0 || !Number.isFinite(v)) { out[i] = 0; continue; }
      out[i] = maxval <= 255
        ? mapNorm(v)
        : Math.min(65535, Math.round(v * depthScale));
    }
    return { width, height, depth: out };
  }

  const twoByte = maxval > 255;
  const need = count * (twoByte ? 2 : 1);
  if (buf.length - dataOffset < need) {
    throw new Error(`P5 PGM carries ${buf.length - dataOffset} bytes, expected at least ${need}`);
  }
  if (twoByte) {
    for (let i = 0; i < count; i++) {
      const v = buf.readUInt16BE(dataOffset + i * 2);
      if (v === 0) { out[i] = 0; continue; }
      out[i] = invertDepth
        ? mapNorm(v)
        : Math.min(65535, Math.round(v * depthScale));
    }
  } else {
    for (let i = 0; i < count; i++) {
      out[i] = mapNorm(buf[dataOffset + i]);
    }
  }
  return { width, height, depth: out };
}

function parsePpm(buf) {
  const hdr = readPnmHeader(buf);
  if (hdr.magic !== 'P6') throw new Error(`expected PPM magic P6, got ${hdr.magic}`);
  const need = hdr.width * hdr.height * 3;
  if (buf.length - hdr.dataOffset < need) {
    throw new Error(`P6 PPM carries ${buf.length - hdr.dataOffset} bytes, expected ${need}`);
  }
  return {
    width: hdr.width,
    height: hdr.height,
    rgb: new Uint8Array(buf.buffer, buf.byteOffset + hdr.dataOffset, need),
  };
}

/** Nearest-neighbour resample (and optional horizontal mirror) onto the Kinect 512x424 grid. */
export function resampleDepthU16(src, srcW, srcH, dstW = DEPTH_W, dstH = DEPTH_H, mirror = false) {
  if (srcW === dstW && srcH === dstH && !mirror) {
    return src instanceof Uint16Array ? src : new Uint16Array(src);
  }
  const out = new Uint16Array(dstW * dstH);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / dstH));
    const srcRow = sy * srcW;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const mx = mirror ? dstW - 1 - x : x;
      const sx = Math.min(srcW - 1, Math.floor(((mx + 0.5) * srcW) / dstW));
      out[dstRow + x] = src[srcRow + sx];
    }
  }
  return out;
}

function resampleRgb(src, srcW, srcH, dstW = DEPTH_W, dstH = DEPTH_H, mirror = false) {
  if (srcW === dstW && srcH === dstH && !mirror) return src;
  const out = new Uint8Array(dstW * dstH * 3);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / dstH));
    for (let x = 0; x < dstW; x++) {
      const mx = mirror ? dstW - 1 - x : x;
      const sx = Math.min(srcW - 1, Math.floor(((mx + 0.5) * srcW) / dstW));
      const si = (sy * srcW + sx) * 3;
      const di = (y * dstW + x) * 3;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
    }
  }
  return out;
}

function depthToShadedRgb(depth, minDepth = 400, maxDepth = 5000) {
  const rgb = new Uint8Array(DEPTH_W * DEPTH_H * 3);
  const span = Math.max(1, maxDepth - minDepth);
  for (let i = 0; i < DEPTH_W * DEPTH_H; i++) {
    const mm = depth[i];
    if (mm === 0) {
      rgb[i * 3] = 8;
      rgb[i * 3 + 1] = 10;
      rgb[i * 3 + 2] = 14;
      continue;
    }
    const t = Math.min(1, Math.max(0, 1 - (mm - minDepth) / span));
    // Cool-to-warm depth tint matching Braindance's palette.
    let r; let g; let b;
    if (t < 0.5) {
      const u = t * 2;
      r = 16 + u * 24;
      g = 28 + u * 160;
      b = 74 + u * 130;
    } else {
      const u = (t - 0.5) * 2;
      r = 40 + u * 210;
      g = 188 - u * 70;
      b = 204 - u * 120;
    }
    rgb[i * 3] = Math.round(r);
    rgb[i * 3 + 1] = Math.round(g);
    rgb[i * 3 + 2] = Math.round(b);
  }
  return rgb;
}

// ---- Procedural multi-object 3D demo scene ----

/** Generates one frame of a multi-object synthetic 3D scene (room, floor, monolith, orbiting torus, sphere). */
export function generateDemoFrame(phase, intrinsics = { fx: DEFAULT_FX, fy: DEFAULT_FY, cx: DEFAULT_CX, cy: DEFAULT_CY }) {
  const depth = new Uint16Array(DEPTH_W * DEPTH_H);
  const rgb = new Uint8Array(DEPTH_W * DEPTH_H * 3);
  const { fx, fy, cx, cy } = intrinsics;

  const angle = phase * Math.PI * 2;
  const ballX = Math.sin(angle) * 0.55;
  const ballY = 0.22 + Math.cos(angle * 2) * 0.14;
  const ballZ = 1.65 + Math.cos(angle) * 0.22;
  const ballR = 0.24;

  const pillarX = -0.68;
  const pillarZ = 2.25;
  const pillarHalfW = 0.18;
  const pillarHalfD = 0.18;

  const ringCx = 0.52;
  const ringCy = -0.05 + Math.sin(angle) * 0.12;
  const ringCz = 2.05;
  const ringR = 0.34;
  const ringTube = 0.085;

  for (let row = 0; row < DEPTH_H; row++) {
    const ny = -(row + 0.5 - cy) / fy;
    const rowOff = row * DEPTH_W;
    for (let col = 0; col < DEPTH_W; col++) {
      const nx = -(col + 0.5 - cx) / fx;
      const idx = rowOff + col;

      let z = 3.5;
      let mat = 0; // 0 wall, 1 floor, 2 sphere, 3 monolith, 4 ring

      // Floor plane at y = -0.95m
      if (ny < -1e-5) {
        const floorZ = -0.95 / ny;
        if (floorZ > 0.35 && floorZ < z) {
          z = floorZ;
          mat = 1;
        }
      }

      // Ray unit vector pointing along +z depth
      const invLen = 1 / Math.hypot(nx, ny, 1);
      const ux = nx * invLen;
      const uy = ny * invLen;
      const uz = invLen;

      // 1) Orbiting sphere (exact ray-sphere hit)
      {
        const ocx = -ballX; const ocy = -ballY; const ocz = -ballZ;
        const b = 2 * (ux * ocx + uy * ocy + uz * ocz);
        const c = ocx * ocx + ocy * ocy + ocz * ocz - ballR * ballR;
        const disc = b * b - 4 * c;
        if (disc > 0) {
          const hit = (-b - Math.sqrt(disc)) * 0.5;
          if (hit > 0.3) {
            const hz = uz * hit;
            if (hz < z) { z = hz; mat = 2; }
          }
        }
      }

      // 2) Vertical monolith box (ray-AABB hit)
      {
        const minX = pillarX - pillarHalfW; const maxX = pillarX + pillarHalfW;
        const minY = -0.95; const maxY = 0.55;
        const minZ = pillarZ - pillarHalfD; const maxZ = pillarZ + pillarHalfD;
        let tmin = 0.3;
        let tmax = 4.0;
        const invX = Math.abs(nx) > 1e-6 ? 1 / nx : 1e9;
        const invY = Math.abs(ny) > 1e-6 ? 1 / ny : 1e9;
        const tx1 = minX * invX; const tx2 = maxX * invX;
        tmin = Math.max(tmin, Math.min(tx1, tx2));
        tmax = Math.min(tmax, Math.max(tx1, tx2));
        const ty1 = minY * invY; const ty2 = maxY * invY;
        tmin = Math.max(tmin, Math.min(ty1, ty2));
        tmax = Math.min(tmax, Math.max(ty1, ty2));
        tmin = Math.max(tmin, minZ);
        tmax = Math.min(tmax, maxZ);
        if (tmax > tmin && tmin < z) {
          z = tmin;
          mat = 3;
        }
      }

      // 3) Floating ring / torus approximation along ray at z = ringCz
      {
        const rx = nx * ringCz - ringCx;
        const ry = ny * ringCz - ringCy;
        const radial = Math.hypot(rx, ry);
        const dRing = Math.abs(radial - ringR);
        if (dRing < ringTube) {
          const bulge = Math.sqrt(ringTube * ringTube - dRing * dRing);
          const rz = ringCz - bulge;
          if (rz > 0.3 && rz < z) {
            z = rz;
            mat = 4;
          }
        }
      }

      // Deliberate no-reading band on back wall so downstream readers exercise zero depth.
      const shadow = mat === 0 && row > 44 && row < 64 && col > 340 && col < 460;
      const mm = shadow ? 0 : Math.round(Math.min(z, 8.0) * 1000);
      depth[idx] = mm;

      let r; let g; let b;
      if (mm === 0) {
        r = 10; g = 12; b = 16;
      } else if (mat === 0) {
        const stripe = ((col >> 4) + (row >> 5)) & 1 ? 22 : 0;
        r = 56 + stripe; g = 72 + stripe; b = 96 + stripe;
      } else if (mat === 1) {
        const tile = ((Math.floor(nx * z * 4) + Math.floor(z * 4)) & 1) ? 28 : 0;
        r = 68 + tile; g = 64 + tile; b = 58 + tile;
      } else if (mat === 2) {
        const s = 1 - Math.min(1, (z - (ballZ - ballR)) / (ballR * 1.4));
        r = Math.round(50 + 195 * s);
        g = Math.round(140 + 95 * s);
        b = Math.round(210 + 40 * s);
      } else if (mat === 3) {
        const s = 1 - Math.min(1, (z - (pillarZ - pillarHalfD)) / (pillarHalfD * 2));
        r = Math.round(180 + 55 * s);
        g = Math.round(92 + 50 * s);
        b = Math.round(64 + 30 * s);
      } else {
        const s = 1 - Math.min(1, (ringCz - z) / ringTube);
        r = Math.round(235 - 40 * s);
        g = Math.round(190 - 50 * s);
        b = Math.round(60 + 40 * s);
      }
      const h = Math.imul(idx ^ 0x9e3779b9, 0x85ebca6b);
      const grain = ((h >>> 25) & 15) - 7;
      rgb[idx * 3] = Math.max(0, Math.min(255, r + grain));
      rgb[idx * 3 + 1] = Math.max(0, Math.min(255, g + grain));
      rgb[idx * 3 + 2] = Math.max(0, Math.min(255, b + grain));
    }
  }
  return { depth, rgb };
}

// ---- .knct message builders & validation ----

function buildHelloJson({ source, intrinsics, hasColor }) {
  return JSON.stringify({
    format: CAPTURE_FORMAT,
    serial: 'imported-0000',
    firmware: 'import-depth',
    source,
    width: DEPTH_W,
    height: DEPTH_H,
    fx: intrinsics.fx,
    fy: intrinsics.fy,
    cx: intrinsics.cx,
    cy: intrinsics.cy,
    color: Boolean(hasColor),
  });
}

function buildFramePayload(depth, jpeg, stampMs) {
  const expectedDepthBytes = DEPTH_W * DEPTH_H * 2;
  if (!(depth instanceof Uint16Array) || depth.byteLength !== expectedDepthBytes) {
    throw new Error(`depth grid must be ${DEPTH_W}x${DEPTH_H} u16 (${expectedDepthBytes} bytes)`);
  }
  const colorLen = jpeg ? jpeg.length : 0;
  const totalPayload = 16 + expectedDepthBytes + colorLen;
  if (totalPayload > MAX_PAYLOAD_BYTES) {
    throw new Error(`frame payload ${totalPayload} exceeds MAX_PAYLOAD_BYTES (${MAX_PAYLOAD_BYTES})`);
  }
  const payload = Buffer.allocUnsafe(totalPayload);
  payload.writeUInt32LE(expectedDepthBytes, 0);
  payload.writeUInt32LE(colorLen, 4);
  payload.writeBigUInt64LE(BigInt(stampMs), 8);
  Buffer.from(depth.buffer, depth.byteOffset, expectedDepthBytes).copy(payload, 16);
  if (colorLen > 0) jpeg.copy(payload, 16 + expectedDepthBytes);
  return payload;
}

function makeWriter(outPath) {
  const tempPath = `${outPath}.part`;
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  const stream = createWriteStream(tempPath);
  let writeErr = null;
  const waiting = new Set();
  stream.on('error', (err) => {
    writeErr = err;
    for (const rej of waiting) rej(err);
    waiting.clear();
  });

  const write = (buf) => new Promise((res, rej) => {
    if (writeErr) { rej(writeErr); return; }
    if (stream.write(buf)) { res(); return; }
    waiting.add(rej);
    stream.once('drain', () => { waiting.delete(rej); res(); });
  });

  const finish = async () => {
    await new Promise((res, rej) => stream.end((err) => (err ? rej(err) : res())));
    if (writeErr) throw writeErr;
    renameSync(tempPath, outPath);
  };

  const abort = () => {
    try { stream.destroy(); } catch { /* ignore */ }
    try { rmSync(tempPath, { force: true }); } catch { /* ignore */ }
  };

  return { write, finish, abort };
}

function loadDepthFile(filePath, opts) {
  const ext = extname(filePath).toLowerCase();
  const buf = readFileSync(filePath);
  if (ext === '.pgm') {
    const parsed = parsePgm(buf, opts);
    return {
      depth: resampleDepthU16(parsed.depth, parsed.width, parsed.height, DEPTH_W, DEPTH_H, opts.mirror),
      intrinsics: null,
    };
  }
  if (ext === '.json') {
    const doc = JSON.parse(buf.toString('utf8'));
    const arr = Array.isArray(doc) ? doc : doc.depth;
    if (!Array.isArray(arr)) throw new Error(`${filePath}: JSON must be a depth array or { depth: [...] }`);
    const srcW = Math.trunc(doc.width ?? opts.width ?? DEPTH_W);
    const srcH = Math.trunc(doc.height ?? opts.height ?? DEPTH_H);
    if (arr.length < srcW * srcH) {
      throw new Error(`${filePath}: JSON depth length ${arr.length} < ${srcW}x${srcH}`);
    }
    const raw = new Uint16Array(srcW * srcH);
    for (let i = 0; i < raw.length; i++) {
      const v = Number(arr[i]) * opts.depthScale;
      raw[i] = Number.isFinite(v) && v > 0 ? Math.min(65535, Math.round(v)) : 0;
    }
    return {
      depth: resampleDepthU16(raw, srcW, srcH, DEPTH_W, DEPTH_H, opts.mirror),
      intrinsics: doc.intrinsics ?? null,
    };
  }
  if (ext === '.raw' || ext === '.bin' || ext === '.u16' || ext === '.depth') {
    const srcW = Math.trunc(opts.width ?? DEPTH_W);
    const srcH = Math.trunc(opts.height ?? DEPTH_H);
    const need = srcW * srcH * 2;
    if (buf.length < need) {
      throw new Error(`${filePath}: raw u16 file is ${buf.length} bytes, expected ${need} for ${srcW}x${srcH}`);
    }
    const raw = new Uint16Array(srcW * srcH);
    for (let i = 0; i < raw.length; i++) {
      const v = buf.readUInt16LE(i * 2);
      raw[i] = v > 0 ? Math.min(65535, Math.round(v * opts.depthScale)) : 0;
    }
    return {
      depth: resampleDepthU16(raw, srcW, srcH, DEPTH_W, DEPTH_H, opts.mirror),
      intrinsics: null,
    };
  }
  throw new Error(`${filePath}: unsupported depth file extension ${ext} (supported: .pgm, .raw, .bin, .u16, .depth, .json)`);
}

function loadColorForFrame(colorFile, depth, opts) {
  if (opts.noColor) return null;
  if (colorFile) {
    const ext = extname(colorFile).toLowerCase();
    const buf = readFileSync(colorFile);
    if (ext === '.jpg' || ext === '.jpeg') {
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
        throw new Error(`${colorFile}: not a valid JPEG (missing SOI marker)`);
      }
      return buf;
    }
    if (ext === '.ppm') {
      const parsed = parsePpm(buf);
      const rgb = resampleRgb(parsed.rgb, parsed.width, parsed.height, DEPTH_W, DEPTH_H, opts.mirror);
      return encodeBaselineJpeg(rgb, DEPTH_W, DEPTH_H, opts.quality);
    }
  }
  const shaded = depthToShadedRgb(depth, opts.minDepth, opts.maxDepth);
  return encodeBaselineJpeg(shaded, DEPTH_W, DEPTH_H, opts.quality);
}

function checkFfmpeg(bin = 'ffmpeg') {
  const probe = spawnSync(bin, ['-version'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    throw new Error(
      `ffmpeg is required for --video/--depth-video import, but "${bin}" was not found or failed to execute. `
      + 'Install ffmpeg (e.g. brew install ffmpeg) or pass --depth-dir / --demo instead.',
    );
  }
}

function decodeVideoFramesFfmpeg(bin, videoPath, pixFmt, bytesPerFrame, fps) {
  const args = [
    '-v', 'error',
    '-i', videoPath,
    '-vf', `fps=${fps},scale=${DEPTH_W}:${DEPTH_H}:flags=neighbor`,
    '-f', 'rawvideo',
    '-pix_fmt', pixFmt,
    'pipe:1',
  ];
  const res = spawnSync(bin, args, { maxBuffer: 512 * 1024 * 1024 });
  if (res.error || res.status !== 0) {
    const stderr = res.stderr ? res.stderr.toString('utf8').trim() : res.error?.message;
    throw new Error(`ffmpeg failed decoding ${videoPath}: ${stderr}`);
  }
  const raw = res.stdout;
  const count = Math.floor(raw.length / bytesPerFrame);
  const frames = [];
  for (let i = 0; i < count; i++) {
    frames.push(raw.subarray(i * bytesPerFrame, (i + 1) * bytesPerFrame));
  }
  return frames;
}

/**
 * Programmatic importer writing a validated format-1 `.knct` file from demo, directory, or video
 * inputs.
 */
export async function importDepth(options) {
  const {
    outPath,
    mode,
    depthDir = null,
    colorDir = null,
    videoPath = null,
    depthVideoPath = null,
    frames = 60,
    fps = 30,
    quality = 82,
    width = DEPTH_W,
    height = DEPTH_H,
    minDepth = 400,
    maxDepth = 5000,
    depthScale = 1,
    invertDepth = false,
    mirror = false,
    noColor = false,
    force = false,
    ffmpegBin = 'ffmpeg',
    intrinsics: userIntrinsics = {},
  } = options;

  if (!outPath) throw new Error('an output .knct path is required');
  if (existsSync(outPath) && !force) {
    const st = statSync(outPath);
    throw new Error(
      `refusing to overwrite ${outPath} (${(st.size / 1024 / 1024).toFixed(2)}MB). `
      + 'Pass --force to replace it.',
    );
  }
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`fps must be > 0, got ${fps}`);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new Error(`quality must be an integer 1..100, got ${quality}`);
  }

  const intrinsics = {
    fx: Number.isFinite(userIntrinsics.fx) ? userIntrinsics.fx : DEFAULT_FX,
    fy: Number.isFinite(userIntrinsics.fy) ? userIntrinsics.fy : DEFAULT_FY,
    cx: Number.isFinite(userIntrinsics.cx) ? userIntrinsics.cx : DEFAULT_CX,
    cy: Number.isFinite(userIntrinsics.cy) ? userIntrinsics.cy : DEFAULT_CY,
  };

  if (mode === 'video') {
    if (!videoPath || !depthVideoPath) {
      throw new Error('--video and --depth-video must both be supplied for video import');
    }
    checkFfmpeg(ffmpegBin);
    if (!existsSync(videoPath)) throw new Error(`color video not found: ${videoPath}`);
    if (!existsSync(depthVideoPath)) throw new Error(`depth video not found: ${depthVideoPath}`);
  }

  let depthFiles = [];
  let colorFiles = [];
  if (mode === 'dir') {
    if (!depthDir || !existsSync(depthDir)) {
      throw new Error(`depth directory not found: ${depthDir}`);
    }
    const SUPPORTED_DEPTH = new Set(['.pgm', '.raw', '.bin', '.u16', '.depth', '.json']);
    depthFiles = readdirSync(depthDir)
      .filter((f) => !f.startsWith('.') && SUPPORTED_DEPTH.has(extname(f).toLowerCase()))
      .sort()
      .map((f) => join(depthDir, f));
    if (depthFiles.length === 0) {
      throw new Error(`no supported depth files (.pgm, .raw, .bin, .u16, .depth, .json) in ${depthDir}`);
    }
    if (colorDir) {
      if (!existsSync(colorDir)) throw new Error(`color directory not found: ${colorDir}`);
      const SUPPORTED_COLOR = new Set(['.jpg', '.jpeg', '.ppm']);
      colorFiles = readdirSync(colorDir)
        .filter((f) => !f.startsWith('.') && SUPPORTED_COLOR.has(extname(f).toLowerCase()))
        .sort()
        .map((f) => join(colorDir, f));
    }
  }

  const writer = makeWriter(outPath);
  let writtenFrames = 0;
  let totalColorBytes = 0;

  try {
    if (mode === 'demo') {
      if (!Number.isInteger(frames) || frames <= 0) {
        throw new Error(`--frames must be a positive integer, got ${frames}`);
      }
      const helloMsg = encodeMessage(TYPE_HELLO, Buffer.from(buildHelloJson({
        source: 'procedural-demo',
        intrinsics,
        hasColor: !noColor,
      }), 'utf8'));
      if (helloMsg.readUInt32LE(0) !== MAGIC) throw new Error('protocol magic mismatch');
      await writer.write(helloMsg);

      for (let i = 0; i < frames; i++) {
        const phase = i / frames;
        const { depth, rgb } = generateDemoFrame(phase, intrinsics);
        const jpeg = noColor ? null : encodeBaselineJpeg(rgb, DEPTH_W, DEPTH_H, quality);
        if (jpeg) totalColorBytes += jpeg.length;
        const stampMs = STAMP_ORIGIN + Math.round((i * 1000) / fps);
        const payload = buildFramePayload(depth, jpeg, stampMs);
        await writer.write(encodeMessage(TYPE_FRAME, payload));
        writtenFrames++;
      }
    } else if (mode === 'dir') {
      const parseOpts = { width, height, minDepth, maxDepth, depthScale, invertDepth, mirror, quality, noColor };
      const first = loadDepthFile(depthFiles[0], parseOpts);
      const effectiveIntrinsics = {
        fx: first.intrinsics?.fx ?? intrinsics.fx,
        fy: first.intrinsics?.fy ?? intrinsics.fy,
        cx: first.intrinsics?.cx ?? intrinsics.cx,
        cy: first.intrinsics?.cy ?? intrinsics.cy,
      };
      await writer.write(encodeMessage(TYPE_HELLO, Buffer.from(buildHelloJson({
        source: 'depth-dir',
        intrinsics: effectiveIntrinsics,
        hasColor: !noColor,
      }), 'utf8')));

      for (let i = 0; i < depthFiles.length; i++) {
        const loaded = i === 0 ? first : loadDepthFile(depthFiles[i], parseOpts);
        const colorFile = i < colorFiles.length ? colorFiles[i] : null;
        const jpeg = loadColorForFrame(colorFile, loaded.depth, parseOpts);
        if (jpeg) totalColorBytes += jpeg.length;
        const stampMs = STAMP_ORIGIN + Math.round((i * 1000) / fps);
        const payload = buildFramePayload(loaded.depth, jpeg, stampMs);
        await writer.write(encodeMessage(TYPE_FRAME, payload));
        writtenFrames++;
      }
    } else if (mode === 'video') {
      const rgbFrames = noColor
        ? []
        : decodeVideoFramesFfmpeg(ffmpegBin, videoPath, 'rgb24', DEPTH_W * DEPTH_H * 3, fps);
      const depthFrames = decodeVideoFramesFfmpeg(ffmpegBin, depthVideoPath, 'gray16le', DEPTH_W * DEPTH_H * 2, fps);
      const count = noColor ? depthFrames.length : Math.min(rgbFrames.length, depthFrames.length);
      if (count === 0) throw new Error('ffmpeg decoded zero frames from input videos');

      await writer.write(encodeMessage(TYPE_HELLO, Buffer.from(buildHelloJson({
        source: 'video-depth',
        intrinsics,
        hasColor: !noColor,
      }), 'utf8')));

      for (let i = 0; i < count; i++) {
        const rawBuf = depthFrames[i];
        const depth = new Uint16Array(DEPTH_W * DEPTH_H);
        for (let p = 0; p < depth.length; p++) {
          const v = rawBuf.readUInt16LE(p * 2);
          if (v === 0) { depth[p] = 0; continue; }
          const t = v / 65535;
          const u = invertDepth ? 1 - t : t;
          depth[p] = Math.min(65535, Math.max(1, Math.round(minDepth + u * (maxDepth - minDepth))));
        }
        const finalDepth = mirror ? resampleDepthU16(depth, DEPTH_W, DEPTH_H, DEPTH_W, DEPTH_H, true) : depth;
        const rgb = noColor ? null : (mirror ? resampleRgb(rgbFrames[i], DEPTH_W, DEPTH_H, DEPTH_W, DEPTH_H, true) : rgbFrames[i]);
        const jpeg = rgb ? encodeBaselineJpeg(rgb, DEPTH_W, DEPTH_H, quality) : null;
        if (jpeg) totalColorBytes += jpeg.length;
        const stampMs = STAMP_ORIGIN + Math.round((i * 1000) / fps);
        await writer.write(encodeMessage(TYPE_FRAME, buildFramePayload(finalDepth, jpeg, stampMs)));
        writtenFrames++;
      }
    } else {
      throw new Error(`unknown import mode: ${mode}`);
    }

    await writer.finish();
    return {
      outPath,
      frames: writtenFrames,
      fps,
      format: CAPTURE_FORMAT,
      meanColorBytes: writtenFrames > 0 ? Math.round(totalColorBytes / writtenFrames) : 0,
    };
  } catch (err) {
    writer.abort();
    throw err;
  }
}

// ---- CLI argument parser ----

function parseCliArgs(argv) {
  const VALUED = new Set([
    '--depth-dir', '--color-dir', '--video', '--depth-video',
    '--frames', '--fps', '--quality', '--width', '--height',
    '--min-depth', '--max-depth', '--depth-scale',
    '--fx', '--fy', '--cx', '--cy', '--ffmpeg',
  ]);
  const FLAGS = new Set(['--demo', '--procedural', '--invert-depth', '--mirror', '--no-color', '--force', '--help', '-h']);

  const values = {};
  const flags = new Set();
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUED.has(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} requires a value`);
      values[a] = argv[++i];
      continue;
    }
    if (FLAGS.has(a)) {
      flags.add(a);
      continue;
    }
    if (a.startsWith('-')) {
      throw new Error(`unknown option ${a}`);
    }
    positional.push(a);
  }
  return { values, flags, positional };
}

function usage() {
  return [
    'usage:',
    '  node tools/import-depth.mjs <out.knct> --demo [--frames 60] [--fps 30] [--quality 82] [--force]',
    '  node tools/import-depth.mjs <out.knct> --depth-dir DIR [--color-dir DIR] [--width W] [--height H] [--invert-depth] [--force]',
    '  node tools/import-depth.mjs <out.knct> --video COLOR.mp4 --depth-video DEPTH.mp4 [--min-depth 400] [--max-depth 5000] [--force]',
  ].join('\n');
}

const isMain = process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  try {
    const { values, flags, positional } = parseCliArgs(process.argv.slice(2));
    if (flags.has('--help') || flags.has('-h') || positional.length !== 1) {
      console.error(usage());
      process.exit(flags.has('--help') || flags.has('-h') ? 0 : 2);
    }

    const isDemo = flags.has('--demo') || flags.has('--procedural');
    const hasDir = Boolean(values['--depth-dir']);
    const hasVideo = Boolean(values['--video'] || values['--depth-video']);
    const modeCount = Number(isDemo) + Number(hasDir) + Number(hasVideo);
    if (modeCount !== 1) {
      console.error('[import-depth] choose exactly one source mode: --demo, --depth-dir, or --video + --depth-video');
      console.error(usage());
      process.exit(2);
    }

    const mode = isDemo ? 'demo' : hasDir ? 'dir' : 'video';
    const num = (k, def) => (values[k] !== undefined ? Number(values[k]) : def);
    const optNum = (k) => (values[k] !== undefined ? Number(values[k]) : undefined);

    const summary = await importDepth({
      outPath: positional[0],
      mode,
      depthDir: values['--depth-dir'] ?? null,
      colorDir: values['--color-dir'] ?? null,
      videoPath: values['--video'] ?? null,
      depthVideoPath: values['--depth-video'] ?? null,
      frames: num('--frames', 60),
      fps: num('--fps', 30),
      quality: num('--quality', 82),
      width: num('--width', DEPTH_W),
      height: num('--height', DEPTH_H),
      minDepth: num('--min-depth', 400),
      maxDepth: num('--max-depth', 5000),
      depthScale: num('--depth-scale', 1),
      invertDepth: flags.has('--invert-depth'),
      mirror: flags.has('--mirror'),
      noColor: flags.has('--no-color'),
      force: flags.has('--force'),
      ffmpegBin: values['--ffmpeg'] ?? 'ffmpeg',
      intrinsics: {
        fx: optNum('--fx'),
        fy: optNum('--fy'),
        cx: optNum('--cx'),
        cy: optNum('--cy'),
      },
    });
    console.log(
      `[import-depth] ${summary.outPath}: ${summary.frames} frames at ${summary.fps}fps `
      + `(format ${summary.format}, mean colour ${(summary.meanColorBytes / 1024).toFixed(1)}KB)`,
    );
  } catch (err) {
    console.error(`[import-depth] ${err.message}`);
    process.exit(2);
  }
}
