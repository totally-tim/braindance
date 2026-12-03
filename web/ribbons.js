// Topographic scanline ribbons overlay driven directly from the active clip's depth and
// colour frame. Emits horizontal and/or vertical LineSegments across the 512x424 depth grid,
// breaking cleanly wherever depth jumps past `edgeTol` or drops to zero.

import * as THREE from 'three';
import { DEPTH_H, DEPTH_W, POINTS } from './format.js';
import { CLIP_FAR_DEFAULT, CLIP_NEAR_DEFAULT, unprojectPixel } from './crop-box.js';

export const RIBBON_DEFAULTS = Object.freeze({
  enabled: false,
  stride: 6,
  axis: 'h',
  edgeTol: 120,
  opacity: 0.75,
  colorMode: 'cyan',
  nearClip: CLIP_NEAR_DEFAULT,
  farClip: CLIP_FAR_DEFAULT,
});

const DEPTH_RAMP = [
  [0.06, 0.10, 0.28],
  [0.15, 0.72, 0.78],
  [0.98, 0.78, 0.32],
  [0.96, 0.29, 0.42],
];

function sampleDepthRamp(t, out, offset) {
  const u = Math.max(0, Math.min(1, t));
  let a;
  let b;
  let f;
  if (u < 0.33) {
    a = DEPTH_RAMP[0];
    b = DEPTH_RAMP[1];
    f = u / 0.33;
  } else if (u < 0.66) {
    a = DEPTH_RAMP[1];
    b = DEPTH_RAMP[2];
    f = (u - 0.33) / 0.33;
  } else {
    a = DEPTH_RAMP[2];
    b = DEPTH_RAMP[3];
    f = (u - 0.66) / 0.34;
  }
  out[offset] = a[0] + (b[0] - a[0]) * f;
  out[offset + 1] = a[1] + (b[1] - a[1]) * f;
  out[offset + 2] = a[2] + (b[2] - a[2]) * f;
}

function writeVertexColor(mode, pixelIdx, depthM, nearM, invSpan, rgbPixels, rgbStride, out, offset) {
  const t = Math.max(0, Math.min(1, (depthM - nearM) * invSpan));
  if (mode === 'depth') {
    sampleDepthRamp(1 - t, out, offset);
    return;
  }
  if (mode === 'rgb') {
    if (rgbPixels && pixelIdx * rgbStride + 2 < rgbPixels.length) {
      const k = pixelIdx * rgbStride;
      out[offset] = rgbPixels[k] / 255;
      out[offset + 1] = rgbPixels[k + 1] / 255;
      out[offset + 2] = rgbPixels[k + 2] / 255;
    } else {
      out[offset] = 0.7;
      out[offset + 1] = 0.7;
      out[offset + 2] = 0.7;
    }
    return;
  }
  const shade = 1.0 - t * 0.55;
  if (mode === 'crimson') {
    out[offset] = 0.96 * shade;
    out[offset + 1] = 0.16 * shade;
    out[offset + 2] = 0.28 * shade;
    return;
  }
  // Default: luminous cyan scanlines.
  out[offset] = 0.16 * shade;
  out[offset + 1] = 0.88 * shade;
  out[offset + 2] = 0.98 * shade;
}

function normalizeColorPixels(colorImage, canvasHolder) {
  if (!colorImage) return { data: null, stride: 4 };
  if (colorImage instanceof Uint8Array || colorImage instanceof Uint8ClampedArray) {
    if (colorImage.length >= POINTS * 4) return { data: colorImage, stride: 4 };
    if (colorImage.length >= POINTS * 3) return { data: colorImage, stride: 3 };
    return { data: null, stride: 4 };
  }
  if (colorImage.data && (colorImage.data instanceof Uint8Array || colorImage.data instanceof Uint8ClampedArray)) {
    const stride = colorImage.data.length >= POINTS * 4 ? 4 : 3;
    return { data: colorImage.data, stride };
  }
  if (canvasHolder && typeof document !== 'undefined') {
    if (!canvasHolder.canvas) {
      canvasHolder.canvas = document.createElement('canvas');
      canvasHolder.canvas.width = DEPTH_W;
      canvasHolder.canvas.height = DEPTH_H;
      canvasHolder.ctx = canvasHolder.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (canvasHolder.ctx) {
      try {
        canvasHolder.ctx.drawImage(colorImage, 0, 0, DEPTH_W, DEPTH_H);
        return { data: canvasHolder.ctx.getImageData(0, 0, DEPTH_W, DEPTH_H).data, stride: 4 };
      } catch {
        return { data: null, stride: 4 };
      }
    }
  }
  return { data: null, stride: 4 };
}

/**
 * Pure geometry builder for scanline ribbons. Produces flat `LineSegments` position and colour
 * buffers from a 512x424 u16 millimetre depth grid and optional colour buffer.
 */
export function buildRibbonSegments(depthU16, colorImage, intrinsics, opts = {}, scratch = null) {
  const empty = {
    positions: scratch?.positions ?? new Float32Array(0),
    colors: scratch?.colors ?? new Float32Array(0),
    vertexCount: 0,
    segmentCount: 0,
  };
  if (!depthU16 || depthU16.length < POINTS) return empty;
  if (!intrinsics || !(intrinsics.fx > 0) || !(intrinsics.fy > 0)) return empty;

  const stride = Math.max(1, Math.min(64, Math.round(opts.stride ?? RIBBON_DEFAULTS.stride)));
  const axis = opts.axis ?? RIBBON_DEFAULTS.axis;
  const wantH = axis === 'h' || axis === 'both';
  const wantV = axis === 'v' || axis === 'both';
  if (!wantH && !wantV) return empty;

  const edgeTol = Math.max(0, Number.isFinite(opts.edgeTol) ? opts.edgeTol : RIBBON_DEFAULTS.edgeTol);
  const colorMode = opts.colorMode ?? RIBBON_DEFAULTS.colorMode;
  const nearM = Math.max(0.001, Number.isFinite(opts.nearClip) ? opts.nearClip : RIBBON_DEFAULTS.nearClip);
  const farM = Math.max(nearM + 0.001, Number.isFinite(opts.farClip) ? opts.farClip : RIBBON_DEFAULTS.farClip);
  const nearMm = nearM * 1000;
  const farMm = farM * 1000;
  const invSpan = 1 / (farM - nearM);

  const { data: rgbPixels, stride: rgbStride } = colorMode === 'rgb'
    ? normalizeColorPixels(colorImage, scratch?.canvasHolder ?? null)
    : { data: null, stride: 4 };

  const hRows = wantH ? Math.ceil(DEPTH_H / stride) : 0;
  const vCols = wantV ? Math.ceil(DEPTH_W / stride) : 0;
  const maxSegments = hRows * (DEPTH_W - 1) + vCols * (DEPTH_H - 1);
  const neededFloats = maxSegments * 6;

  let positions = scratch?.positions;
  let colors = scratch?.colors;
  if (!positions || positions.length < neededFloats) positions = new Float32Array(neededFloats);
  if (!colors || colors.length < neededFloats) colors = new Float32Array(neededFloats);

  const pt0 = { x: 0, y: 0, z: 0 };
  const pt1 = { x: 0, y: 0, z: 0 };
  let outIdx = 0;

  if (wantH) {
    for (let row = 0; row < DEPTH_H; row += stride) {
      const rowOff = row * DEPTH_W;
      let prevD = depthU16[rowOff];
      let prevValid = prevD > 0 && prevD >= nearMm && prevD <= farMm;
      if (prevValid) unprojectPixel(0, row, prevD * 0.001, intrinsics, pt0);
      for (let col = 1; col < DEPTH_W; col++) {
        const idx = rowOff + col;
        const curD = depthU16[idx];
        const curValid = curD > 0 && curD >= nearMm && curD <= farMm;
        if (curValid) {
          unprojectPixel(col, row, curD * 0.001, intrinsics, pt1);
          if (prevValid && Math.abs(curD - prevD) <= edgeTol) {
            positions[outIdx] = pt0.x;
            positions[outIdx + 1] = pt0.y;
            positions[outIdx + 2] = pt0.z;
            positions[outIdx + 3] = pt1.x;
            positions[outIdx + 4] = pt1.y;
            positions[outIdx + 5] = pt1.z;
            writeVertexColor(colorMode, idx - 1, prevD * 0.001, nearM, invSpan, rgbPixels, rgbStride, colors, outIdx);
            writeVertexColor(colorMode, idx, curD * 0.001, nearM, invSpan, rgbPixels, rgbStride, colors, outIdx + 3);
            outIdx += 6;
          }
          pt0.x = pt1.x;
          pt0.y = pt1.y;
          pt0.z = pt1.z;
        }
        prevD = curD;
        prevValid = curValid;
      }
    }
  }

  if (wantV) {
    for (let col = 0; col < DEPTH_W; col += stride) {
      let prevD = depthU16[col];
      let prevValid = prevD > 0 && prevD >= nearMm && prevD <= farMm;
      if (prevValid) unprojectPixel(col, 0, prevD * 0.001, intrinsics, pt0);
      for (let row = 1; row < DEPTH_H; row++) {
        const idx = row * DEPTH_W + col;
        const curD = depthU16[idx];
        const curValid = curD > 0 && curD >= nearMm && curD <= farMm;
        if (curValid) {
          unprojectPixel(col, row, curD * 0.001, intrinsics, pt1);
          if (prevValid && Math.abs(curD - prevD) <= edgeTol) {
            positions[outIdx] = pt0.x;
            positions[outIdx + 1] = pt0.y;
            positions[outIdx + 2] = pt0.z;
            positions[outIdx + 3] = pt1.x;
            positions[outIdx + 4] = pt1.y;
            positions[outIdx + 5] = pt1.z;
            writeVertexColor(colorMode, idx - DEPTH_W, prevD * 0.001, nearM, invSpan, rgbPixels, rgbStride, colors, outIdx);
            writeVertexColor(colorMode, idx, curD * 0.001, nearM, invSpan, rgbPixels, rgbStride, colors, outIdx + 3);
            outIdx += 6;
          }
          pt0.x = pt1.x;
          pt0.y = pt1.y;
          pt0.z = pt1.z;
        }
        prevD = curD;
        prevValid = curValid;
      }
    }
  }

  const vertexCount = outIdx / 3;
  const segmentCount = outIdx / 6;
  return { positions, colors, vertexCount, segmentCount };
}

/**
 * Creates a Three.js `LineSegments` topographic scanline ribbon overlay attached to `scene`.
 */
export function createRibbonOverlay(scene) {
  const geometry = new THREE.BufferGeometry();
  const initialFloats = 6 * 1024;
  const scratch = {
    positions: new Float32Array(initialFloats),
    colors: new Float32Array(initialFloats),
    canvasHolder: { canvas: null, ctx: null },
  };
  let posAttr = new THREE.BufferAttribute(scratch.positions, 3);
  let colAttr = new THREE.BufferAttribute(scratch.colors, 3);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colAttr);
  geometry.setDrawRange(0, 0);

  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: RIBBON_DEFAULTS.opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const lines = new THREE.LineSegments(geometry, material);
  lines.frustumCulled = false;
  lines.visible = false;

  const level = new THREE.Group();
  const transform = new THREE.Group();
  level.add(lines);
  transform.add(level);
  if (scene) scene.add(transform);

  let segmentCount = 0;

  function update(depthU16, colorImage, intrinsics, opts = {}) {
    if (!opts?.enabled) {
      lines.visible = false;
      geometry.setDrawRange(0, 0);
      segmentCount = 0;
      return 0;
    }
    const built = buildRibbonSegments(depthU16, colorImage, intrinsics, opts, scratch);
    if (built.positions !== scratch.positions) {
      scratch.positions = built.positions;
      posAttr = new THREE.BufferAttribute(scratch.positions, 3);
      geometry.setAttribute('position', posAttr);
    } else {
      posAttr.needsUpdate = true;
    }
    if (built.colors !== scratch.colors) {
      scratch.colors = built.colors;
      colAttr = new THREE.BufferAttribute(scratch.colors, 3);
      geometry.setAttribute('color', colAttr);
    } else {
      colAttr.needsUpdate = true;
    }
    const opacity = Number.isFinite(opts.opacity)
      ? Math.max(0, Math.min(1, opts.opacity))
      : RIBBON_DEFAULTS.opacity;
    material.opacity = opacity;
    geometry.setDrawRange(0, built.vertexCount);
    lines.visible = built.vertexCount > 0 && opacity > 0;
    segmentCount = built.segmentCount;
    return segmentCount;
  }

  function setTransform(levelQuat, pos, rot) {
    if (levelQuat) {
      if (Array.isArray(levelQuat)) {
        level.quaternion.set(levelQuat[0], levelQuat[1], levelQuat[2], levelQuat[3]);
      } else {
        level.quaternion.copy(levelQuat);
      }
    }
    if (pos) {
      if (Array.isArray(pos)) {
        transform.position.set(pos[0], pos[1], pos[2]);
      } else {
        transform.position.copy(pos);
      }
    }
    if (rot) {
      if (Array.isArray(rot)) {
        if (rot.length === 4) transform.quaternion.set(rot[0], rot[1], rot[2], rot[3]);
        else transform.rotation.set(rot[0], rot[1], rot[2]);
      } else if (rot.isQuaternion) {
        transform.quaternion.copy(rot);
      } else if (rot.isEuler) {
        transform.rotation.copy(rot);
      } else if (typeof rot.x === 'number') {
        transform.rotation.set(rot.x, rot.y ?? 0, rot.z ?? 0);
      }
    }
  }

  function getSegmentCount() {
    return segmentCount;
  }

  function dispose() {
    transform.removeFromParent();
    level.remove(lines);
    transform.remove(level);
    geometry.dispose();
    material.dispose();
  }

  return { update, setTransform, getSegmentCount, dispose, object: transform, lines };
}
