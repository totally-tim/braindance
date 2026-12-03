import * as THREE from 'three';
import { DEPTH_H, DEPTH_W } from './format.js';
import {
  CLIP_FAR_DEFAULT,
  CLIP_NEAR_DEFAULT,
  CROP_BOX_GLSL,
  CROP_LIMIT,
  FRAMING_DEFAULTS,
  outsideCropBox,
  unprojectPixel,
} from './crop-box.js';
import { tiltQuaternion } from './world-tilt.js';
import { projectionScaleForVerticalFov } from './lens.js';

export const MAX_STATUES = 8;
export const SLIT_SCAN_DEFAULT_SLICES = 16;
export const SLIT_SCAN_AXES = Object.freeze(['x', 'y', 'z', 'radial']);

const DEFAULT_FOV_DEG = 50;
const MIN_SPREAD_M = 0.05;
const MAX_SPREAD_M = 8.0;

const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

const axisIndexOf = (axis) => {
  const idx = SLIT_SCAN_AXES.indexOf(axis);
  if (idx < 0) {
    throw new Error(`unknown slit-scan axis ${JSON.stringify(axis)}: expected one of ${SLIT_SCAN_AXES.join(', ')}`);
  }
  return idx;
};

const STATUE_VERTEX_SHADER = /* glsl */ `
precision highp float;

in vec3 color;

uniform float bufferHeight;
uniform float pointCeiling;
uniform float lensReference;
uniform float pointSize;

out vec3 vColor;

void main() {
  vColor = color;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;

  float k = bufferHeight / 1080.0;
  float zoom = projectionMatrix[1][1] / lensReference;
  float dist = max(0.15, -mv.z);
  gl_PointSize = clamp(pointSize * zoom * k / dist, 1.0, pointCeiling);
}
`;

const STATUE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float opacity;

in vec3 vColor;
out vec4 fragColor;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float falloff = smoothstep(0.25, 0.02, r2);
  float alpha = opacity * falloff;
  if (alpha <= 0.001) discard;
  fragColor = vec4(vColor, alpha);
}
`;

// RawShaderMaterial with GLSL3 prepends `#version 300 es` only, so built-in matrices
// and `position` are declared explicitly.
const SLIT_SCAN_VERTEX_SHADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp usampler2DArray;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

in vec3 position;

uniform usampler2DArray uDepthSlices;
uniform vec2 uFocal;
uniform vec2 uCenter;
uniform vec2 uResolution;
uniform float uBufferHeight;
uniform float uPointCeiling;
uniform float uLensReference;
uniform float uPointSize;
uniform float uSnapDelta;
uniform int uHead;
uniform int uSliceCount;
uniform int uCapacity;
uniform int uAxis;
uniform vec3 uRegionCentre;
uniform float uSpread;
uniform float uDelayDepth;

uniform float nearClip;
uniform float farClip;
uniform float cropL;
uniform float cropR;
uniform float cropB;
uniform float cropT;
uniform float cropOn;

out vec2 vUv;
out float vDepth;
out float vSlot0;
out float vSlot1;
out float vFrac;

${CROP_BOX_GLSL}

vec3 unproject(vec2 pixel, float z) {
  return vec3(
    -(pixel.x + 0.5 - uCenter.x) / uFocal.x * z,
    -(pixel.y + 0.5 - uCenter.y) / uFocal.y * z,
    -z
  );
}

int slotForAge(int age) {
  int c = max(1, uCapacity);
  int raw = uHead - age;
  return ((raw % c) + c) % c;
}

float depthAtSlice(ivec2 px, int slot) {
  return float(texelFetch(uDepthSlices, ivec3(px, slot), 0).r);
}

float computeAxisNorm(vec3 p) {
  float span = max(0.05, uSpread);
  float halfSpan = span * 0.5;
  vec3 d = p - uRegionCentre;
  if (uAxis == 0) return clamp((d.x + halfSpan) / span, 0.0, 1.0);
  if (uAxis == 1) return clamp((d.y + halfSpan) / span, 0.0, 1.0);
  if (uAxis == 2) return clamp((d.z + halfSpan) / span, 0.0, 1.0);
  return clamp(length(d) / span, 0.0, 1.0);
}

void main() {
  if (uSliceCount <= 0 || uHead < 0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  ivec2 px = ivec2(position.xy);
  float mmRef = depthAtSlice(px, uHead);
  // Fall back to the subject plane ray when the newest frame is empty at this pixel so
  // trailing motion still samples past slices instead of punching holes.
  float zRef = mmRef > 0.0 ? mmRef * 0.001 : max(0.2, -uRegionCentre.z);
  vec3 posRef = unproject(position.xy, zRef);

  float norm = computeAxisNorm(posRef);
  float maxAge = float(max(0, uSliceCount - 1));
  float delayF = norm * maxAge * clamp(uDelayDepth, 0.0, 1.0);
  int age0 = int(floor(delayF));
  int age1 = min(uSliceCount - 1, age0 + 1);
  float frac = delayF - float(age0);

  int s0 = slotForAge(age0);
  int s1 = slotForAge(age1);
  float mm0 = depthAtSlice(px, s0);
  float mm1 = depthAtSlice(px, s1);

  float mm = 0.0;
  float blend = frac;
  if (mm0 > 0.0 && mm1 > 0.0) {
    if (abs(mm1 - mm0) < uSnapDelta) {
      mm = mix(mm0, mm1, frac);
    } else {
      mm = frac < 0.5 ? mm0 : mm1;
      blend = frac < 0.5 ? 0.0 : 1.0;
    }
  } else if (mm0 > 0.0) {
    mm = mm0;
    blend = 0.0;
  } else if (mm1 > 0.0) {
    mm = mm1;
    blend = 1.0;
  }

  if (mm <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float z = mm * 0.001;
  if (outsideDepthPair(z)) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec3 pos = unproject(position.xy, z);
  if (outsideLateral(pos.xy)) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vUv = (position.xy + 0.5) / uResolution;
  vDepth = z;
  vSlot0 = float(s0);
  vSlot1 = float(s1);
  vFrac = blend;

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  float k = uBufferHeight / 1080.0;
  float zoom = projectionMatrix[1][1] / uLensReference;
  float dist = max(0.15, -mv.z);
  gl_PointSize = clamp(uPointSize * zoom * k / dist, 1.0, uPointCeiling);
}
`;

const SLIT_SCAN_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
precision highp sampler2DArray;

uniform sampler2DArray uColorSlices;
uniform int uHasColor;
uniform float uOpacity;
uniform float nearClip;
uniform float farClip;

in vec2 vUv;
in float vDepth;
in float vSlot0;
in float vSlot1;
in float vFrac;

out vec4 fragColor;

vec3 depthRamp(float t) {
  vec3 a = vec3(0.06, 0.10, 0.28);
  vec3 b = vec3(0.15, 0.72, 0.78);
  vec3 c = vec3(0.98, 0.78, 0.32);
  vec3 d = vec3(0.96, 0.29, 0.42);
  return t < 0.33 ? mix(a, b, t / 0.33)
       : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33)
                  : mix(c, d, (t - 0.66) / 0.34);
}

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float falloff = smoothstep(0.25, 0.02, r2);

  float t = clamp((vDepth - nearClip) / max(0.001, farClip - nearClip), 0.0, 1.0);
  vec3 col;
  if (uHasColor == 1) {
    vec3 c0 = texture(uColorSlices, vec3(vUv, vSlot0)).rgb;
    vec3 c1 = texture(uColorSlices, vec3(vUv, vSlot1)).rgb;
    col = mix(c0, c1, vFrac);
  } else {
    col = depthRamp(1.0 - t);
  }

  float alpha = uOpacity * falloff;
  if (alpha <= 0.001) discard;
  fragColor = vec4(col, alpha);
}
`;

/** Maps a delay age (`0` = newest, `count - 1` = oldest) to its ring-buffer layer index. */
export function ringSlotForAge(head, count, capacity, age) {
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new Error(`ring capacity must be an integer >= 1, got ${JSON.stringify(capacity)}`);
  }
  if (!Number.isInteger(count) || count <= 0) return -1;
  if (!Number.isInteger(head) || head < 0 || head >= capacity) {
    throw new Error(`ring head ${JSON.stringify(head)} out of bounds for capacity ${capacity}`);
  }
  const maxAge = Math.min(count, capacity) - 1;
  const clamped = Math.max(0, Math.min(maxAge, Math.floor(Number.isFinite(age) ? age : 0)));
  return (((head - clamped) % capacity) + capacity) % capacity;
}

/** Normalized `[0, 1]` slit-scan time delay for a 3D point along `x`, `y`, `z`, or `radial`. */
export function computeSlitDelayNorm(point, axis, regionCentre, spread = 1.5) {
  const axisIdx = axisIndexOf(axis);
  const span = Math.max(MIN_SPREAD_M, Number.isFinite(spread) ? spread : 1.5);
  const halfSpan = span * 0.5;
  const cx = regionCentre?.x ?? 0;
  const cy = regionCentre?.y ?? 0;
  const cz = regionCentre?.z ?? -2;
  const dx = point.x - cx;
  const dy = point.y - cy;
  const dz = point.z - cz;
  if (axisIdx === 0) return clamp01((dx + halfSpan) / span);
  if (axisIdx === 1) return clamp01((dy + halfSpan) / span);
  if (axisIdx === 2) return clamp01((dz + halfSpan) / span);
  return clamp01(Math.hypot(dx, dy, dz) / span);
}

/** Resolves the exact two ring-buffer slots and blend fraction for one 3D point. */
export function resolveSlitSample(
  point,
  { axis = 'x', regionCentre = { x: 0, y: 0, z: -2 }, spread = 1.5, delayDepth = 1, head = -1, count = 0, capacity = SLIT_SCAN_DEFAULT_SLICES } = {},
) {
  const norm = computeSlitDelayNorm(point, axis, regionCentre, spread);
  if (count <= 0 || head < 0) {
    return { norm, delayFrames: 0, slot0: -1, slot1: -1, frac: 0 };
  }
  const maxAge = Math.max(0, Math.min(count, capacity) - 1);
  const delayFrames = norm * maxAge * clamp01(Number.isFinite(delayDepth) ? delayDepth : 1);
  const age0 = Math.floor(delayFrames);
  const age1 = Math.min(maxAge, age0 + 1);
  return {
    norm,
    delayFrames,
    slot0: ringSlotForAge(head, count, capacity, age0),
    slot1: ringSlotForAge(head, count, capacity, age1),
    frac: delayFrames - age0,
  };
}

/**
 * Bounded CPU ring-buffer of recent depth (`Uint16Array`) and RGBA (`Uint8Array`) frames.
 * Backs the slit-scan `DataArrayTexture`s and is directly testable without WebGL.
 */
export function createSlitScanRing({
  capacity = SLIT_SCAN_DEFAULT_SLICES,
  width = DEPTH_W,
  height = DEPTH_H,
} = {}) {
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 64) {
    throw new Error(`slit-scan capacity must be an integer in 2..64, got ${JSON.stringify(capacity)}`);
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`slit-scan grid must have positive integer dimensions, got ${width}x${height}`);
  }

  const pixels = width * height;
  const depthData = new Uint16Array(pixels * capacity);
  const colorData = new Uint8Array(pixels * 4 * capacity);
  const hasColorMask = new Uint8Array(capacity);

  let head = -1;
  let count = 0;

  function push(depth, rgba = null) {
    if (!(depth instanceof Uint16Array) || depth.length !== pixels) {
      throw new Error(`slit-scan frame requires a Uint16Array of ${pixels} samples`);
    }
    if (rgba !== null) {
      const validRgba = (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)
        && rgba.length === pixels * 4;
      if (!validRgba) {
        throw new Error(`slit-scan RGBA buffer must have ${pixels * 4} bytes`);
      }
    }
    head = (head + 1) % capacity;
    count = Math.min(capacity, count + 1);
    depthData.set(depth, head * pixels);
    if (rgba !== null) {
      colorData.set(rgba, head * pixels * 4);
      hasColorMask[head] = 1;
    } else {
      hasColorMask[head] = 0;
    }
    return { slot: head, count };
  }

  function slotForAge(age) {
    return ringSlotForAge(head, count, capacity, age);
  }

  function sliceDepth(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= capacity) {
      throw new Error(`slice slot ${slot} out of bounds for capacity ${capacity}`);
    }
    return depthData.subarray(slot * pixels, (slot + 1) * pixels);
  }

  function sliceColor(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= capacity) {
      throw new Error(`slice slot ${slot} out of bounds for capacity ${capacity}`);
    }
    return colorData.subarray(slot * pixels * 4, (slot + 1) * pixels * 4);
  }

  function hasAnyColor() {
    for (let i = 0; i < count; i++) {
      if (hasColorMask[slotForAge(i)] === 1) return true;
    }
    return false;
  }

  function clear() {
    head = -1;
    count = 0;
    depthData.fill(0);
    hasColorMask.fill(0);
  }

  function getState() {
    return { head, count, capacity, width, height };
  }

  return {
    depthData,
    colorData,
    push,
    slotForAge,
    sliceDepth,
    sliceColor,
    hasAnyColor,
    clear,
    getState,
  };
}

/**
 * Snapshots one depth + optional RGBA frame into a cropped, levelled static point buffer
 * suitable for freezing as an independent 3D statue.
 */
export function snapshotStatueGeometry({
  depth,
  rgba = null,
  width = DEPTH_W,
  height = DEPTH_H,
  intrinsics,
  crop = FRAMING_DEFAULTS,
  tilt = 0,
  roll = 0,
  stride = 1,
} = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`statue snapshot requires positive grid dimensions, got ${width}x${height}`);
  }
  const pixels = width * height;
  if (!(depth instanceof Uint16Array) || depth.length !== pixels) {
    throw new Error(`statue snapshot requires a Uint16Array of ${pixels} depth samples`);
  }
  if (!intrinsics || !(intrinsics.fx > 0) || !(intrinsics.fy > 0)
    || !Number.isFinite(intrinsics.cx) || !Number.isFinite(intrinsics.cy)) {
    throw new Error('statue snapshot requires valid sensor intrinsics { fx, fy, cx, cy }');
  }
  if (!Number.isInteger(stride) || stride < 1) {
    throw new Error(`statue snapshot stride must be an integer >= 1, got ${JSON.stringify(stride)}`);
  }
  if (rgba !== null) {
    const validRgba = (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)
      && rgba.length >= pixels * 4;
    if (!validRgba) {
      throw new Error(`statue snapshot RGBA buffer needs at least ${pixels * 4} bytes`);
    }
  }

  const faces = {
    crop: crop?.crop ?? FRAMING_DEFAULTS.crop,
    near: crop?.near ?? FRAMING_DEFAULTS.near,
    far: crop?.far ?? FRAMING_DEFAULTS.far,
    left: crop?.left ?? FRAMING_DEFAULTS.left,
    right: crop?.right ?? FRAMING_DEFAULTS.right,
    bottom: crop?.bottom ?? FRAMING_DEFAULTS.bottom,
    top: crop?.top ?? FRAMING_DEFAULTS.top,
  };

  const maxRows = Math.ceil(height / stride);
  const maxCols = Math.ceil(width / stride);
  const maxPoints = maxRows * maxCols;
  const posScratch = new Float32Array(maxPoints * 3);
  const colScratch = new Float32Array(maxPoints * 3);

  const q = tiltQuaternion(
    Number.isFinite(tilt) ? tilt : 0,
    Number.isFinite(roll) ? roll : 0,
    new THREE.Quaternion(),
  );
  const pt = new THREE.Vector3();
  const depthSpan = Math.max(0.001, faces.far - faces.near);

  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let row = 0; row < height; row += stride) {
    const rowOff = row * width;
    for (let col = 0; col < width; col += stride) {
      const idx = rowOff + col;
      const mm = depth[idx];
      if (mm === 0) continue;
      const zMetres = mm * 0.001;
      unprojectPixel(col, row, zMetres, intrinsics, pt);
      // Crop is evaluated in sensor space before levelling rotation, matching `cloud-shader.js`.
      if (outsideCropBox(faces, pt)) continue;

      pt.applyQuaternion(q);
      const out = count * 3;
      posScratch[out] = pt.x;
      posScratch[out + 1] = pt.y;
      posScratch[out + 2] = pt.z;

      if (rgba !== null) {
        const cOff = idx * 4;
        colScratch[out] = rgba[cOff] / 255;
        colScratch[out + 1] = rgba[cOff + 1] / 255;
        colScratch[out + 2] = rgba[cOff + 2] / 255;
      } else {
        const shade = 1 - clamp01((zMetres - faces.near) / depthSpan) * 0.6;
        colScratch[out] = 0.72 * shade;
        colScratch[out + 1] = 0.80 * shade;
        colScratch[out + 2] = 0.88 * shade;
      }

      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.z < minZ) minZ = pt.z;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
      if (pt.z > maxZ) maxZ = pt.z;
      count++;
    }
  }

  return {
    positions: posScratch.slice(0, count * 3),
    colors: colScratch.slice(0, count * 3),
    count,
    bounds: count > 0 ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null,
  };
}

function makePixelGridGeometry(width, height) {
  const count = width * height;
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  for (let row = 0, i = 0; row < height; row++) {
    for (let col = 0; col < width; col++, i++) {
      positions[i * 3] = col;
      positions[i * 3 + 1] = row;
      positions[i * 3 + 2] = 0;
    }
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -3), 12);
  return geometry;
}

function extractImageRgba(image, width, height, scratch) {
  if (!image) return null;
  if (!scratch.ctx) {
    if (typeof OffscreenCanvas === 'function') {
      scratch.canvas = new OffscreenCanvas(width, height);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      scratch.canvas = document.createElement('canvas');
      scratch.canvas.width = width;
      scratch.canvas.height = height;
    } else {
      return null;
    }
    scratch.ctx = scratch.canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!scratch.ctx) return null;
  scratch.ctx.drawImage(image, 0, 0, width, height);
  return scratch.ctx.getImageData(0, 0, width, height).data;
}

/**
 * Combined 3D controller for Freeze Statues (up to 8 static levelled sculptures)
 * and Volumetric Slit-Scan (bounded ring-buffer of depth+colour slices rendered via
 * a custom GLSL3 RawShaderMaterial).
 */
export function createTimeSculpture({
  scene = null,
  maxStatues = MAX_STATUES,
  slices = SLIT_SCAN_DEFAULT_SLICES,
  width = DEPTH_W,
  height = DEPTH_H,
} = {}) {
  if (!Number.isInteger(maxStatues) || maxStatues < 1) {
    throw new Error(`maxStatues must be an integer >= 1, got ${JSON.stringify(maxStatues)}`);
  }

  const rootGroup = new THREE.Group();
  rootGroup.name = 'timeSculpture';
  const statuesGroup = new THREE.Group();
  statuesGroup.name = 'timeSculptureStatues';
  const slitScanGroup = new THREE.Group();
  slitScanGroup.name = 'timeSculptureSlitScan';
  slitScanGroup.visible = false;
  rootGroup.add(statuesGroup, slitScanGroup);
  if (scene) scene.add(rootGroup);

  const ring = createSlitScanRing({ capacity: slices, width, height });

  const depthArrayTex = new THREE.DataArrayTexture(ring.depthData, width, height, slices);
  depthArrayTex.format = THREE.RedIntegerFormat;
  depthArrayTex.type = THREE.UnsignedShortType;
  depthArrayTex.internalFormat = 'R16UI';
  depthArrayTex.minFilter = THREE.NearestFilter;
  depthArrayTex.magFilter = THREE.NearestFilter;
  depthArrayTex.generateMipmaps = false;
  depthArrayTex.needsUpdate = true;

  const colorArrayTex = new THREE.DataArrayTexture(ring.colorData, width, height, slices);
  colorArrayTex.format = THREE.RGBAFormat;
  colorArrayTex.type = THREE.UnsignedByteType;
  colorArrayTex.colorSpace = THREE.SRGBColorSpace;
  colorArrayTex.minFilter = THREE.LinearFilter;
  colorArrayTex.magFilter = THREE.LinearFilter;
  colorArrayTex.generateMipmaps = false;
  colorArrayTex.needsUpdate = true;

  const viewport = {
    bufferHeight: 1080,
    pointCeiling: 64,
    lensReference: projectionScaleForVerticalFov(DEFAULT_FOV_DEG),
    pointSize: 9,
    opacity: 1,
  };

  const slitUniforms = {
    uDepthSlices: { value: depthArrayTex },
    uColorSlices: { value: colorArrayTex },
    uHasColor: { value: 0 },
    uFocal: { value: new THREE.Vector2(366, 366) },
    uCenter: { value: new THREE.Vector2(width * 0.5, height * 0.5) },
    uResolution: { value: new THREE.Vector2(width, height) },
    uBufferHeight: { value: viewport.bufferHeight },
    uPointCeiling: { value: viewport.pointCeiling },
    uLensReference: { value: viewport.lensReference },
    uPointSize: { value: viewport.pointSize },
    uOpacity: { value: viewport.opacity },
    uSnapDelta: { value: 250 },
    uHead: { value: -1 },
    uSliceCount: { value: 0 },
    uCapacity: { value: slices },
    uAxis: { value: 0 },
    uRegionCentre: { value: new THREE.Vector3(0, 0, -2) },
    uSpread: { value: 1.5 },
    uDelayDepth: { value: 1.0 },
    nearClip: { value: CLIP_NEAR_DEFAULT },
    farClip: { value: CLIP_FAR_DEFAULT },
    cropL: { value: -CROP_LIMIT },
    cropR: { value: CROP_LIMIT },
    cropB: { value: -CROP_LIMIT },
    cropT: { value: CROP_LIMIT },
    cropOn: { value: 1 },
  };

  const slitGeometry = makePixelGridGeometry(width, height);
  const slitMaterial = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: slitUniforms,
    vertexShader: SLIT_SCAN_VERTEX_SHADER,
    fragmentShader: SLIT_SCAN_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: true,
  });

  const slitPoints = new THREE.Points(slitGeometry, slitMaterial);
  slitPoints.name = 'volumetricSlitScan';
  slitPoints.frustumCulled = false;
  slitScanGroup.add(slitPoints);

  const canvasScratch = { canvas: null, ctx: null };
  const statues = [];
  let nextStatueNum = 1;
  let slitEnabled = false;
  let slitAxis = 'x';

  function dropStatue(snapshotInput, { label = null } = {}) {
    if (statues.length >= maxStatues) {
      throw new Error(`statue limit reached (${maxStatues}): remove or clear one first`);
    }
    const rgba = snapshotInput?.rgba
      ?? (snapshotInput?.colorImage ? extractImageRgba(snapshotInput.colorImage, width, height, canvasScratch) : null);
    const snap = snapshotStatueGeometry({
      ...snapshotInput,
      rgba,
      width: snapshotInput?.width ?? width,
      height: snapshotInput?.height ?? height,
    });
    if (snap.count === 0) {
      throw new Error('no visible points in current frame to freeze as a statue');
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(snap.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(snap.colors, 3));
    geometry.computeBoundingSphere();

    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        bufferHeight: { value: viewport.bufferHeight },
        pointCeiling: { value: viewport.pointCeiling },
        lensReference: { value: viewport.lensReference },
        pointSize: { value: viewport.pointSize },
        opacity: { value: viewport.opacity },
      },
      vertexShader: STATUE_VERTEX_SHADER,
      fragmentShader: STATUE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
    });

    const id = `statue-${nextStatueNum}`;
    const resolvedLabel = typeof label === 'string' && label.trim()
      ? label.trim()
      : `Statue ${nextStatueNum}`;
    nextStatueNum++;

    const points = new THREE.Points(geometry, material);
    points.name = id;
    points.frustumCulled = false;
    statuesGroup.add(points);

    const record = { id, label: resolvedLabel, visible: true, count: snap.count, bounds: snap.bounds, points, geometry, material };
    statues.push(record);
    return { id: record.id, label: record.label, visible: record.visible, count: record.count, bounds: record.bounds };
  }

  function setStatueVisible(id, visible) {
    const rec = statues.find((s) => s.id === id);
    if (!rec) return false;
    rec.visible = Boolean(visible);
    rec.points.visible = rec.visible;
    return true;
  }

  function removeStatue(id) {
    const idx = statues.findIndex((s) => s.id === id);
    if (idx < 0) return false;
    const [rec] = statues.splice(idx, 1);
    rec.points.removeFromParent();
    rec.geometry.dispose();
    rec.material.dispose();
    return true;
  }

  function clearStatues() {
    while (statues.length > 0) {
      const rec = statues.pop();
      rec.points.removeFromParent();
      rec.geometry.dispose();
      rec.material.dispose();
    }
  }

  function listStatues() {
    return statues.map((s) => ({
      id: s.id,
      label: s.label,
      visible: s.visible,
      count: s.count,
      bounds: s.bounds,
    }));
  }

  function setIntrinsics({ fx, fy, cx, cy } = {}) {
    if (fx > 0 && fy > 0) slitUniforms.uFocal.value.set(fx, fy);
    if (Number.isFinite(cx) && Number.isFinite(cy)) slitUniforms.uCenter.value.set(cx, cy);
  }

  function setLevelling(tilt, roll) {
    tiltQuaternion(
      Number.isFinite(tilt) ? tilt : 0,
      Number.isFinite(roll) ? roll : 0,
      slitScanGroup.quaternion,
    );
  }

  function setCrop({ crop, near, far, left, right, bottom, top } = {}) {
    if (crop !== undefined) slitUniforms.cropOn.value = crop ? 1 : 0;
    if (Number.isFinite(near)) slitUniforms.nearClip.value = near;
    if (Number.isFinite(far)) slitUniforms.farClip.value = far;
    if (Number.isFinite(left)) slitUniforms.cropL.value = left;
    if (Number.isFinite(right)) slitUniforms.cropR.value = right;
    if (Number.isFinite(bottom)) slitUniforms.cropB.value = bottom;
    if (Number.isFinite(top)) slitUniforms.cropT.value = top;
  }

  function setRegionCentre(x, y, z) {
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      slitUniforms.uRegionCentre.value.set(x, y, z);
    }
  }

  function setSlitScanEnabled(enabled) {
    slitEnabled = Boolean(enabled);
    slitScanGroup.visible = slitEnabled && ring.getState().count > 0;
  }

  function setSlitScanAxis(axis) {
    slitUniforms.uAxis.value = axisIndexOf(axis);
    slitAxis = axis;
  }

  function setSlitScanSpread(spread) {
    if (!Number.isFinite(spread)) return;
    slitUniforms.uSpread.value = Math.max(MIN_SPREAD_M, Math.min(MAX_SPREAD_M, spread));
  }

  function setSlitScanDelay(delayDepth) {
    if (!Number.isFinite(delayDepth)) return;
    slitUniforms.uDelayDepth.value = clamp01(delayDepth);
  }

  function pushSlitScanFrame({
    depth,
    rgba = null,
    colorImage = null,
    intrinsics = null,
    tilt = null,
    roll = null,
    crop = null,
  } = {}) {
    const resolvedRgba = rgba
      ?? (colorImage ? extractImageRgba(colorImage, width, height, canvasScratch) : null);
    const { slot, count } = ring.push(depth, resolvedRgba);

    if (typeof depthArrayTex.addLayerUpdate === 'function') depthArrayTex.addLayerUpdate(slot);
    depthArrayTex.needsUpdate = true;

    if (resolvedRgba !== null) {
      if (typeof colorArrayTex.addLayerUpdate === 'function') colorArrayTex.addLayerUpdate(slot);
      colorArrayTex.needsUpdate = true;
    }

    slitUniforms.uHead.value = slot;
    slitUniforms.uSliceCount.value = count;
    slitUniforms.uHasColor.value = ring.hasAnyColor() ? 1 : 0;

    if (intrinsics) setIntrinsics(intrinsics);
    if (tilt !== null || roll !== null) setLevelling(tilt ?? 0, roll ?? 0);
    if (crop) setCrop(crop);

    slitScanGroup.visible = slitEnabled && count > 0;
    return { slot, count };
  }

  function clearSlitScan() {
    ring.clear();
    slitUniforms.uHead.value = -1;
    slitUniforms.uSliceCount.value = 0;
    slitUniforms.uHasColor.value = 0;
    depthArrayTex.needsUpdate = true;
    slitScanGroup.visible = false;
  }

  function setViewport({ bufferHeight, pointCeiling, lensReference, pointSize, opacity } = {}) {
    if (Number.isFinite(bufferHeight) && bufferHeight > 0) viewport.bufferHeight = bufferHeight;
    if (Number.isFinite(pointCeiling) && pointCeiling > 0) viewport.pointCeiling = pointCeiling;
    if (Number.isFinite(lensReference) && lensReference > 0) viewport.lensReference = lensReference;
    if (Number.isFinite(pointSize) && pointSize > 0) viewport.pointSize = pointSize;
    if (Number.isFinite(opacity)) viewport.opacity = clamp01(opacity);

    slitUniforms.uBufferHeight.value = viewport.bufferHeight;
    slitUniforms.uPointCeiling.value = viewport.pointCeiling;
    slitUniforms.uLensReference.value = viewport.lensReference;
    slitUniforms.uPointSize.value = viewport.pointSize;
    slitUniforms.uOpacity.value = viewport.opacity;

    for (const s of statues) {
      s.material.uniforms.bufferHeight.value = viewport.bufferHeight;
      s.material.uniforms.pointCeiling.value = viewport.pointCeiling;
      s.material.uniforms.lensReference.value = viewport.lensReference;
      s.material.uniforms.pointSize.value = viewport.pointSize;
      s.material.uniforms.opacity.value = viewport.opacity;
    }
  }

  function getState() {
    const ringState = ring.getState();
    return {
      statues: listStatues(),
      maxStatues,
      slitScan: {
        enabled: slitEnabled,
        visible: slitScanGroup.visible,
        axis: slitAxis,
        spread: slitUniforms.uSpread.value,
        delayDepth: slitUniforms.uDelayDepth.value,
        head: ringState.head,
        sliceCount: ringState.count,
        capacity: ringState.capacity,
      },
    };
  }

  function dispose() {
    clearStatues();
    clearSlitScan();
    rootGroup.removeFromParent();
    slitGeometry.dispose();
    slitMaterial.dispose();
    depthArrayTex.dispose();
    colorArrayTex.dispose();
  }

  return {
    group: rootGroup,
    statuesGroup,
    slitScanGroup,
    slitMaterial,
    dropStatue,
    setStatueVisible,
    removeStatue,
    clearStatues,
    listStatues,
    pushSlitScanFrame,
    setSlitScanEnabled,
    setSlitScanAxis,
    setSlitScanSpread,
    setSlitScanDelay,
    setRegionCentre,
    setIntrinsics,
    setLevelling,
    setCrop,
    clearSlitScan,
    setViewport,
    getState,
    dispose,
  };
}

/**
 * Renders plain editor controls for Volumetric Slit-Scan and Freeze Statues:
 * slit-scan enable toggle, axis selector, spread & delay sliders, statue drop/clear buttons,
 * and per-statue visibility/removal rows.
 */
export function createTimeSculptureControls(ctx = {}) {
  const {
    container = null,
    sculpture,
    doc = globalThis.document,
    getCurrentFrame = null,
    onDropStatue = null,
    onRequestRedraw = () => {},
  } = ctx;

  if (!sculpture) throw new Error('createTimeSculptureControls requires a sculpture controller');
  if (!doc) throw new Error('createTimeSculptureControls requires a document');

  const root = doc.createElement('section');
  root.className = 'time-sculpture-controls';
  root.dataset.surface = 'time-sculpture';

  const enableRow = doc.createElement('label');
  enableRow.className = 'time-sculpture-row';
  const enableInput = doc.createElement('input');
  enableInput.type = 'checkbox';
  const enableText = doc.createElement('span');
  enableText.textContent = 'Slit-scan';
  enableRow.append(enableInput, enableText);

  const axisRow = doc.createElement('label');
  axisRow.className = 'time-sculpture-row';
  const axisText = doc.createElement('span');
  axisText.textContent = 'Axis';
  const axisSelect = doc.createElement('select');
  axisSelect.name = 'slitAxis';
  const axisLabels = { x: 'X', y: 'Y', z: 'Z', radial: 'Radial' };
  for (const axis of SLIT_SCAN_AXES) {
    const opt = doc.createElement('option');
    opt.textContent = axisLabels[axis];
    opt.value = axis;
    axisSelect.append(opt);
  }
  axisRow.append(axisText, axisSelect);

  const spreadRow = doc.createElement('label');
  spreadRow.className = 'time-sculpture-row';
  const spreadText = doc.createElement('span');
  spreadText.textContent = 'Spread';
  const spreadInput = doc.createElement('input');
  spreadInput.type = 'range';
  spreadInput.min = '0.2';
  spreadInput.max = '5';
  spreadInput.step = '0.05';
  const spreadOut = doc.createElement('output');
  spreadRow.append(spreadText, spreadInput, spreadOut);

  const delayRow = doc.createElement('label');
  delayRow.className = 'time-sculpture-row';
  const delayText = doc.createElement('span');
  delayText.textContent = 'Delay';
  const delayInput = doc.createElement('input');
  delayInput.type = 'range';
  delayInput.min = '0';
  delayInput.max = '1';
  delayInput.step = '0.01';
  const delayOut = doc.createElement('output');
  delayRow.append(delayText, delayInput, delayOut);

  const statueActions = doc.createElement('div');
  statueActions.className = 'time-sculpture-actions';
  const dropBtn = doc.createElement('button');
  dropBtn.type = 'button';
  dropBtn.textContent = 'Drop statue';
  const clearStatuesBtn = doc.createElement('button');
  clearStatuesBtn.type = 'button';
  clearStatuesBtn.textContent = 'Clear statues';
  const clearBufferBtn = doc.createElement('button');
  clearBufferBtn.type = 'button';
  clearBufferBtn.textContent = 'Clear buffer';
  statueActions.append(dropBtn, clearStatuesBtn, clearBufferBtn);

  const statueList = doc.createElement('ul');
  statueList.className = 'time-sculpture-statues';

  const status = doc.createElement('span');
  status.className = 'time-sculpture-status';
  status.setAttribute('role', 'status');

  root.append(enableRow, axisRow, spreadRow, delayRow, statueActions, statueList, status);
  if (container) container.append(root);

  function sync(errorText = '') {
    const state = sculpture.getState();
    const ss = state.slitScan;

    enableInput.checked = ss.enabled;
    axisSelect.value = ss.axis;
    spreadInput.value = ss.spread.toFixed(2);
    spreadOut.value = `${ss.spread.toFixed(2)} m`;
    delayInput.value = ss.delayDepth.toFixed(2);
    delayOut.value = `${Math.round(ss.delayDepth * 100)}%`;

    dropBtn.disabled = state.statues.length >= state.maxStatues;
    clearStatuesBtn.disabled = state.statues.length === 0;
    clearBufferBtn.disabled = ss.sliceCount === 0;

    statueList.replaceChildren();
    for (const s of state.statues) {
      const li = doc.createElement('li');
      const toggle = doc.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = s.visible;
      toggle.setAttribute('aria-label', s.label);
      toggle.addEventListener('change', () => {
        sculpture.setStatueVisible(s.id, toggle.checked);
        onRequestRedraw();
      });

      const name = doc.createElement('span');
      name.textContent = `${s.label} · ${s.count}`;

      const removeBtn = doc.createElement('button');
      removeBtn.type = 'button';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => {
        sculpture.removeStatue(s.id);
        sync();
        onRequestRedraw();
      });

      li.append(toggle, name, removeBtn);
      statueList.append(li);
    }

    status.textContent = errorText || `${state.statues.length}/${state.maxStatues} statues · ${ss.sliceCount}/${ss.capacity} slices`;
  }

  const onEnableChange = () => {
    sculpture.setSlitScanEnabled(enableInput.checked);
    sync();
    onRequestRedraw();
  };

  const onAxisChange = () => {
    sculpture.setSlitScanAxis(axisSelect.value);
    sync();
    onRequestRedraw();
  };

  const onSpreadInput = () => {
    sculpture.setSlitScanSpread(Number(spreadInput.value));
    sync();
    onRequestRedraw();
  };

  const onDelayInput = () => {
    sculpture.setSlitScanDelay(Number(delayInput.value));
    sync();
    onRequestRedraw();
  };

  const onDropClick = () => {
    try {
      if (typeof onDropStatue === 'function') {
        onDropStatue();
      } else if (typeof getCurrentFrame === 'function') {
        const frame = getCurrentFrame();
        if (!frame) throw new Error('no active frame to freeze');
        sculpture.dropStatue(frame);
      } else {
        throw new Error('no frame source configured for dropping statues');
      }
      sync();
      onRequestRedraw();
    } catch (err) {
      sync(err.message);
    }
  };

  const onClearStatuesClick = () => {
    sculpture.clearStatues();
    sync();
    onRequestRedraw();
  };

  const onClearBufferClick = () => {
    sculpture.clearSlitScan();
    sync();
    onRequestRedraw();
  };

  enableInput.addEventListener('change', onEnableChange);
  axisSelect.addEventListener('change', onAxisChange);
  spreadInput.addEventListener('input', onSpreadInput);
  delayInput.addEventListener('input', onDelayInput);
  dropBtn.addEventListener('click', onDropClick);
  clearStatuesBtn.addEventListener('click', onClearStatuesClick);
  clearBufferBtn.addEventListener('click', onClearBufferClick);

  sync();

  function dispose() {
    enableInput.removeEventListener('change', onEnableChange);
    axisSelect.removeEventListener('change', onAxisChange);
    spreadInput.removeEventListener('input', onSpreadInput);
    delayInput.removeEventListener('input', onDelayInput);
    dropBtn.removeEventListener('click', onDropClick);
    clearStatuesBtn.removeEventListener('click', onClearStatuesClick);
    clearBufferBtn.removeEventListener('click', onClearBufferClick);
    root.remove();
  }

  return {
    element: root,
    sync,
    dispose,
  };
}
