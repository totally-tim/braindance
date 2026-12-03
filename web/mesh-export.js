// Pure CPU point-cloud extraction matching the vertex shader's crop, displacement, and levelling
// pipeline, plus binary PLY and glTF 2.0 GLB serializers.

import { DEPTH_H, DEPTH_W } from './format.js';
import { FRAMING_DEFAULTS, outsideCropBox, unprojectPixel } from './crop-box.js';

const TWO_PI = 6.2831853;
const DEFAULT_RGB = Object.freeze([178, 178, 178]);

const fract = (x) => x - Math.floor(x);
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Matches `vhash3` in `web/cloud-shader.js`. */
function vhash3(px, py, pz, out) {
  const dx = px * 127.1 + py * 311.7 + pz * 74.7;
  const dy = px * 269.5 + py * 183.3 + pz * 246.1;
  const dz = px * 113.5 + py * 271.9 + pz * 124.6;
  out[0] = fract(Math.sin(dx) * 43758.5453123);
  out[1] = fract(Math.sin(dy) * 43758.5453123);
  out[2] = fract(Math.sin(dz) * 43758.5453123);
}

/** Matches `vnoise3` in `web/cloud-shader.js`, returning [-1, 1] per axis. */
function vnoise3(px, py, pz, out) {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const iz = Math.floor(pz);
  const fx = px - ix;
  const fy = py - iy;
  const fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = [0, 0, 0]; const c100 = [0, 0, 0];
  const c010 = [0, 0, 0]; const c110 = [0, 0, 0];
  const c001 = [0, 0, 0]; const c101 = [0, 0, 0];
  const c011 = [0, 0, 0]; const c111 = [0, 0, 0];

  vhash3(ix, iy, iz, c000);
  vhash3(ix + 1, iy, iz, c100);
  vhash3(ix, iy + 1, iz, c010);
  vhash3(ix + 1, iy + 1, iz, c110);
  vhash3(ix, iy, iz + 1, c001);
  vhash3(ix + 1, iy, iz + 1, c101);
  vhash3(ix, iy + 1, iz + 1, c011);
  vhash3(ix + 1, iy + 1, iz + 1, c111);

  for (let a = 0; a < 3; a++) {
    const x00 = c000[a] + (c100[a] - c000[a]) * ux;
    const x10 = c010[a] + (c110[a] - c010[a]) * ux;
    const x01 = c001[a] + (c101[a] - c001[a]) * ux;
    const x11 = c011[a] + (c111[a] - c011[a]) * ux;
    const y0 = x00 + (x10 - x00) * uy;
    const y1 = x01 + (x11 - x01) * uy;
    out[a] = (y0 + (y1 - y0) * uz) * 2 - 1;
  }
}

/** Matches `sdRoundBox` in `web/cloud-shader.js`. */
function sdRoundBox(px, py, pz, bx, by, bz, r) {
  const qx = Math.abs(px) - bx;
  const qy = Math.abs(py) - by;
  const qz = Math.abs(pz) - bz;
  const outLen = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
  const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
  return outLen + inside - r;
}

/** Matches `regionWeight` in `web/cloud-shader.js`. */
function regionWeight(px, py, pz, centre, half, round, soft) {
  const sd = sdRoundBox(
    px - centre[0], py - centre[1], pz - centre[2],
    half[0], half[1], half[2],
    round,
  );
  return 1 - smoothstep(0, Math.max(1e-4, soft), sd);
}

function readVec3(v, fallback) {
  if (!v) return fallback;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  }
  return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
}

/** 3x3 row-major rotation matrix from unit quaternion [x, y, z, w]. */
function quatToMat3(q) {
  let x = 0; let y = 0; let z = 0; let w = 1;
  if (q) {
    if (Array.isArray(q) || ArrayBuffer.isView(q)) {
      x = Number(q[0]) || 0;
      y = Number(q[1]) || 0;
      z = Number(q[2]) || 0;
      w = Number(q[3]) || 0;
    } else {
      x = Number(q.x) || 0;
      y = Number(q.y) || 0;
      z = Number(q.z) || 0;
      w = Number(q.w) || 0;
    }
    const len = Math.hypot(x, y, z, w);
    if (len > 1e-12) {
      x /= len; y /= len; z /= len; w /= len;
    } else {
      x = 0; y = 0; z = 0; w = 1;
    }
  }
  const xx = x * x; const yy = y * y; const zz = z * z;
  const xy = x * y; const xz = x * z; const yz = y * z;
  const wx = w * x; const wy = w * y; const wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

/**
 * Extracts sculpted 3D points on CPU with the same unprojection, crop, displacement, and levelling
 * order as the GPU cloud shader.
 */
export function extractSculptedPoints(input) {
  if (!input || !input.depth) {
    throw new TypeError('extractSculptedPoints requires a depth Uint16Array');
  }
  const depth = input.depth;
  const width = Math.trunc(input.width ?? DEPTH_W);
  const height = Math.trunc(input.height ?? DEPTH_H);
  if (width <= 0 || height <= 0) {
    throw new RangeError(`invalid depth grid ${width}x${height}`);
  }
  if (depth.length < width * height) {
    throw new RangeError(`depth buffer length ${depth.length} is smaller than ${width}x${height}`);
  }

  const stride = Math.max(1, Math.trunc(input.stride ?? 1));
  const intrinsics = {
    fx: input.intrinsics?.fx ?? 366,
    fy: input.intrinsics?.fy ?? 366,
    cx: input.intrinsics?.cx ?? width / 2,
    cy: input.intrinsics?.cy ?? height / 2,
  };

  const crop = input.crop
    ? { ...FRAMING_DEFAULTS, ...input.crop }
    : FRAMING_DEFAULTS;

  const disp = input.displacement ?? input;
  const lattice = Number(disp.lattice ?? 0);
  const latticeCell = Math.max(1e-4, Number(disp.latticeCell ?? 0.05));
  const noise = Number(disp.noise ?? 0);
  const noiseScale = Number(disp.noiseScale ?? 3);
  const noiseSpeed = Number(disp.noiseSpeed ?? 0.7);
  const regionNoise = Number(disp.regionNoise ?? 0);
  const ripple = Number(disp.ripple ?? 0);
  const rippleFreq = Number(disp.rippleFreq ?? 4);
  const rippleSpeed = Number(disp.rippleSpeed ?? 1);
  const push = Number(disp.push ?? disp.regionPush ?? 0);
  const regionCentre = readVec3(disp.regionCentre, [0, 0, -2]);
  const regionHalf = readVec3(disp.regionHalf, [0, 0, 0]);
  const regionRound = Number(disp.regionRound ?? 0.5);
  const regionSoft = Number(disp.regionSoft ?? 0.2);
  const time = Number(disp.time ?? 0);

  const needsRegion = regionNoise > 0 || push !== 0 || ripple > 0;
  const R = quatToMat3(input.levelQuaternion ?? input.levelling);

  const colorBuf = input.rgba ?? input.color ?? null;
  const colorStride = colorBuf
    ? (colorBuf.length >= width * height * 4 ? 4 : colorBuf.length >= width * height * 3 ? 3 : 0)
    : 0;

  const maxRows = Math.ceil(height / stride);
  const maxCols = Math.ceil(width / stride);
  const maxPoints = maxRows * maxCols;
  const positions = new Float32Array(maxPoints * 3);
  const colors = new Uint8Array(maxPoints * 3);

  const pt = { x: 0, y: 0, z: 0 };
  const nvec = [0, 0, 0];
  const driftX = time * noiseSpeed * 0.7;
  const driftY = time * noiseSpeed * 1.13;
  const driftZ = time * noiseSpeed * 0.31;
  const ripplePhase = Math.floor(time * rippleSpeed * 8) * 0.125;

  let count = 0;
  for (let row = 0; row < height; row += stride) {
    const rowOff = row * width;
    for (let col = 0; col < width; col += stride) {
      const idx = rowOff + col;
      const mm = depth[idx];
      if (mm <= 0) continue;

      const z = mm * 0.001;
      unprojectPixel(col, row, z, intrinsics, pt);
      if (outsideCropBox(crop, pt)) continue;

      const p0x = pt.x;
      const p0y = pt.y;
      const p0z = pt.z;
      let px = p0x;
      let py = p0y;
      let pz = p0z;

      const rw = needsRegion
        ? regionWeight(p0x, p0y, p0z, regionCentre, regionHalf, regionRound, regionSoft)
        : 0;

      // Stage v.regionDisplace: noise (100), push (200), ripple (300).
      const noiseAmp = noise + regionNoise * rw;
      if (noiseAmp > 0) {
        vnoise3(
          p0x * noiseScale + driftX,
          p0y * noiseScale + driftY,
          p0z * noiseScale + driftZ,
          nvec,
        );
        px += noiseAmp * nvec[0];
        py += noiseAmp * nvec[1];
        pz += noiseAmp * nvec[2];
      }

      if (push !== 0 && rw > 0) {
        const ax = p0x - regionCentre[0];
        const ay = p0y - regionCentre[1];
        const az = p0z - regionCentre[2];
        const d = Math.hypot(ax, ay, az);
        if (d > 1e-4) {
          const s = (push * rw) / d;
          px += ax * s;
          py += ay * s;
          pz += az * s;
        }
      }

      if (ripple > 0 && rw > 0) {
        const ox = p0x - regionCentre[0];
        const oy = p0y - regionCentre[1];
        const oz = p0z - regionCentre[2];
        const dist = Math.hypot(ox, oy, oz);
        if (dist > 1e-4) {
          const cycles = dist * rippleFreq - ripplePhase;
          const s = (Math.sin(cycles * TWO_PI) * ripple * rw) / dist;
          px += ox * s;
          py += oy * s;
          pz += oz * s;
        }
      }

      // Levelling rotation into room space; lattice snaps on the levelled grid.
      let wx = R[0] * px + R[1] * py + R[2] * pz;
      let wy = R[3] * px + R[4] * py + R[5] * pz;
      let wz = R[6] * px + R[7] * py + R[8] * pz;

      if (lattice > 0) {
        const cx = Math.floor(wx / latticeCell + 0.5) * latticeCell;
        const cy = Math.floor(wy / latticeCell + 0.5) * latticeCell;
        const cz = Math.floor(wz / latticeCell + 0.5) * latticeCell;
        wx += (cx - wx) * lattice;
        wy += (cy - wy) * lattice;
        wz += (cz - wz) * lattice;
      }

      const outOff = count * 3;
      positions[outOff] = wx;
      positions[outOff + 1] = wy;
      positions[outOff + 2] = wz;

      if (colorStride > 0) {
        const cOff = idx * colorStride;
        colors[outOff] = colorBuf[cOff];
        colors[outOff + 1] = colorBuf[cOff + 1];
        colors[outOff + 2] = colorBuf[cOff + 2];
      } else {
        colors[outOff] = DEFAULT_RGB[0];
        colors[outOff + 1] = DEFAULT_RGB[1];
        colors[outOff + 2] = DEFAULT_RGB[2];
      }
      count++;
    }
  }

  return {
    positions: positions.subarray(0, count * 3),
    colors: colors.subarray(0, count * 3),
    count,
  };
}

const encoder = new TextEncoder();

function validatePointCloud(points) {
  if (!points || typeof points !== 'object') {
    throw new TypeError('point cloud must be an object with { positions, colors, count }');
  }
  const count = Math.trunc(points.count ?? (points.positions ? points.positions.length / 3 : 0));
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`invalid point count ${points.count}`);
  }
  if (!points.positions || points.positions.length < count * 3) {
    throw new RangeError(`positions length is smaller than ${count * 3}`);
  }
  if (points.colors && points.colors.length < count * 3) {
    throw new RangeError(`colors length is smaller than ${count * 3}`);
  }
  return count;
}

/**
 * Encodes `{ positions, colors, count }` into a binary little-endian PLY 1.0 point cloud with
 * float32 `x, y, z` and uchar `red, green, blue` properties.
 */
export function encodePly(points) {
  const count = validatePointCloud(points);
  const { positions, colors } = points;

  const headerText = [
    'ply',
    'format binary_little_endian 1.0',
    'comment Generated by Braindance',
    `element vertex ${count}`,
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header\n',
  ].join('\n');

  const headerBytes = encoder.encode(headerText);
  const stride = 15; // 3 * f32 (12) + 3 * u8 (3)
  const out = new Uint8Array(headerBytes.length + count * stride);
  out.set(headerBytes, 0);

  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let off = headerBytes.length;
  for (let i = 0; i < count; i++) {
    const p = i * 3;
    view.setFloat32(off, positions[p], true);
    view.setFloat32(off + 4, positions[p + 1], true);
    view.setFloat32(off + 8, positions[p + 2], true);
    out[off + 12] = colors ? colors[p] : DEFAULT_RGB[0];
    out[off + 13] = colors ? colors[p + 1] : DEFAULT_RGB[1];
    out[off + 14] = colors ? colors[p + 2] : DEFAULT_RGB[2];
    off += stride;
  }

  return out;
}

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

const pad4 = (n) => (n + 3) & ~3;

/**
 * Encodes `{ positions, colors, count }` into a binary glTF 2.0 `.glb` containing a `POINTS`
 * primitive (`mode: 0`) with 4-byte aligned `POSITION` and `COLOR_0` accessors.
 */
export function encodeGlb(points, options = {}) {
  const count = validatePointCloud(points);
  const { positions, colors } = points;
  const name = typeof options.name === 'string' && options.name.length > 0
    ? options.name
    : 'BraindanceCloud';

  if (count === 0) {
    const emptyDoc = {
      asset: { version: '2.0', generator: 'Braindance' },
      scene: 0,
      scenes: [{ name, nodes: [] }],
      nodes: [],
    };
    const jsonRaw = encoder.encode(JSON.stringify(emptyDoc));
    const jsonPadded = pad4(jsonRaw.length);
    const total = 12 + 8 + jsonPadded;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, GLB_MAGIC, true);
    dv.setUint32(4, GLB_VERSION, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonPadded, true);
    dv.setUint32(16, CHUNK_JSON, true);
    out.set(jsonRaw, 20);
    for (let i = jsonRaw.length; i < jsonPadded; i++) out[20 + i] = 0x20;
    return out;
  }

  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;

  const posBytes = count * 12;
  // glTF 2.0 requires 4-byte element alignment for vertex attributes, so VEC3 u8 uses byteStride 4.
  const colBytes = count * 4;
  const binLength = posBytes + colBytes;
  const binPadded = pad4(binLength);
  const binBuf = new Uint8Array(binPadded);
  const binView = new DataView(binBuf.buffer);

  for (let i = 0; i < count; i++) {
    const p = i * 3;
    const x = Math.fround(positions[p]);
    const y = Math.fround(positions[p + 1]);
    const z = Math.fround(positions[p + 2]);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;

    const pOff = i * 12;
    binView.setFloat32(pOff, x, true);
    binView.setFloat32(pOff + 4, y, true);
    binView.setFloat32(pOff + 8, z, true);

    const cOff = posBytes + i * 4;
    binBuf[cOff] = colors ? colors[p] : DEFAULT_RGB[0];
    binBuf[cOff + 1] = colors ? colors[p + 1] : DEFAULT_RGB[1];
    binBuf[cOff + 2] = colors ? colors[p + 2] : DEFAULT_RGB[2];
    binBuf[cOff + 3] = 255;
  }

  const gltf = {
    asset: { version: '2.0', generator: 'Braindance' },
    scene: 0,
    scenes: [{ name, nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{
      name,
      primitives: [{
        mode: 0,
        attributes: { POSITION: 0, COLOR_0: 1 },
      }],
    }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: colBytes, byteStride: 4, target: 34962 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      {
        bufferView: 1,
        componentType: 5121,
        normalized: true,
        count,
        type: 'VEC3',
      },
    ],
  };

  const jsonRaw = encoder.encode(JSON.stringify(gltf));
  const jsonPadded = pad4(jsonRaw.length);
  const total = 12 + 8 + jsonPadded + 8 + binPadded;

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, GLB_VERSION, true);
  dv.setUint32(8, total, true);

  let off = 12;
  dv.setUint32(off, jsonPadded, true);
  dv.setUint32(off + 4, CHUNK_JSON, true);
  off += 8;
  out.set(jsonRaw, off);
  for (let i = jsonRaw.length; i < jsonPadded; i++) out[off + i] = 0x20;
  off += jsonPadded;

  dv.setUint32(off, binPadded, true);
  dv.setUint32(off + 4, CHUNK_BIN, true);
  off += 8;
  out.set(binBuf, off);

  return out;
}
