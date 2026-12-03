import * as THREE from 'three';
import {
  DEPTH_H,
  DEPTH_W,
  POINTS,
  captureFormatRefusal,
} from './format.js';
import { frameAtOrBefore, sourceTimes } from './clip-plan.js';
import {
  CLIP_FAR_DEFAULT,
  CLIP_NEAR_DEFAULT,
  CROP_BOX_GLSL,
  CROP_LIMIT,
} from './crop-box.js';
import { tiltQuaternion } from './world-tilt.js';
import { projectionScaleForVerticalFov } from './lens.js';

export const GHOST_DEFAULT_OPACITY = 0.42;

const FRAME_HEADER_BYTES = 16;
const DEFAULT_FOV_DEG = 50;

const GHOST_VERTEX_SHADER = /* glsl */ `
precision highp float;
precision highp usampler2D;

uniform usampler2D depthTex;
uniform vec2 focal;
uniform vec2 center;
uniform vec2 resolution;
uniform float bufferHeight;
uniform float pointCeiling;
uniform float lensReference;
uniform float pointSize;
uniform float nearClip;
uniform float farClip;
uniform float cropL;
uniform float cropR;
uniform float cropB;
uniform float cropT;
uniform float cropOn;

out vec2 vUv;
out float vDepth;

${CROP_BOX_GLSL}

void main() {
  ivec2 px = ivec2(position.xy);
  float mm = float(texelFetch(depthTex, px, 0).r);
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

  vec3 pos = vec3(
    -(position.x + 0.5 - center.x) / focal.x * z,
    -(position.y + 0.5 - center.y) / focal.y * z,
    -z
  );
  if (outsideLateral(pos.xy)) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vUv = (position.xy + 0.5) / resolution;
  vDepth = z;

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  float k = bufferHeight / 1080.0;
  float zoom = projectionMatrix[1][1] / lensReference;
  float dist = max(0.15, -mv.z);
  gl_PointSize = clamp(pointSize * zoom * k / dist, 1.0, pointCeiling);
}
`;

const GHOST_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D colorTex;
uniform int hasColor;
uniform float opacity;
uniform float nearClip;
uniform float farClip;
uniform vec3 tint;
uniform float tintMix;

in vec2 vUv;
in float vDepth;

out vec4 fragColor;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float falloff = smoothstep(0.25, 0.02, r2);

  float t = clamp((vDepth - nearClip) / max(0.001, farClip - nearClip), 0.0, 1.0);
  vec3 base = hasColor == 1
    ? texture(colorTex, vUv).rgb
    : mix(vec3(0.45, 0.85, 0.98), vec3(0.12, 0.32, 0.52), t);
  vec3 col = mix(base, tint, tintMix);
  float alpha = opacity * falloff;
  if (alpha <= 0.001) discard;
  fragColor = vec4(col, alpha);
}
`;

/**
 * Decodes a single `/capture/:hash/frame/:n` binary payload:
 * `[u32 depthBytes][u32 colorBytes][u64 stampMs][depth u16s][jpeg bytes]`.
 */
export function parseCaptureFrame(buffer, offset = 0, length = buffer.byteLength) {
  if (!(buffer instanceof ArrayBuffer) && !ArrayBuffer.isView(buffer)) {
    throw new Error('capture frame requires an ArrayBuffer or TypedArray');
  }
  const ab = buffer instanceof ArrayBuffer ? buffer : buffer.buffer;
  const baseOffset = buffer instanceof ArrayBuffer ? offset : buffer.byteOffset + offset;
  if (!Number.isInteger(length) || length < FRAME_HEADER_BYTES || baseOffset + length > ab.byteLength) {
    throw new Error(`capture frame payload too short: ${length} bytes`);
  }
  const view = new DataView(ab, baseOffset, length);
  const depthBytes = view.getUint32(0, true);
  const colorBytes = view.getUint32(4, true);
  const stampLow = view.getUint32(8, true);
  const stampHigh = view.getUint32(12, true);
  const stampMs = stampHigh * 4294967296 + stampLow;

  if (depthBytes !== POINTS * 2) {
    throw new Error(`capture frame carries ${depthBytes} depth bytes, expected ${POINTS * 2}`);
  }
  if (FRAME_HEADER_BYTES + depthBytes + colorBytes > length) {
    throw new Error(
      `capture frame payload truncated: header declares ${depthBytes}+${colorBytes} bytes in ${length} bytes`,
    );
  }

  const depthStart = baseOffset + FRAME_HEADER_BYTES;
  const depth = new Uint16Array(ab.slice(depthStart, depthStart + depthBytes));
  const jpeg = colorBytes > 0
    ? new Uint8Array(ab.slice(depthStart + depthBytes, depthStart + depthBytes + colorBytes))
    : null;

  return { depth, jpeg, stampMs };
}

/** Picks the ghost take frame index for `elapsedSec`, looping or clamping to take duration. */
export function selectGhostFrameIndex(times, elapsedSec, loop = true) {
  if (!Array.isArray(times) || times.length === 0) return -1;
  if (times.length === 1) return 0;
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 0;
  const duration = times[times.length - 1];
  if (!(duration > 0)) return 0;
  const t = loop ? (elapsedSec % duration) : Math.min(elapsedSec, duration);
  return frameAtOrBefore(times, t);
}

/** Builds the `/edit?new=` URL that opens the ghost guide take and newly recorded take together. */
export function buildEditorPairUrl(ghostTakeId, recordedTakeId) {
  if (typeof ghostTakeId !== 'string' || !ghostTakeId.trim()) {
    throw new Error('ghost take id is required to open both takes in editor');
  }
  if (typeof recordedTakeId !== 'string' || !recordedTakeId.trim()) {
    throw new Error('recorded take id is required to open both takes in editor');
  }
  return `/edit?new=${encodeURIComponent(ghostTakeId)},${encodeURIComponent(recordedTakeId)}`;
}

function makePixelGeometry() {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(POINTS * 3);
  for (let row = 0, i = 0; row < DEPTH_H; row++) {
    for (let col = 0; col < DEPTH_W; col++, i++) {
      positions[i * 3] = col;
      positions[i * 3 + 1] = row;
      positions[i * 3 + 2] = 0;
    }
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -3), 12);
  return geometry;
}

async function defaultDecodeJpeg(jpegBytes) {
  if (!jpegBytes || jpegBytes.byteLength === 0) return null;
  if (typeof createImageBitmap !== 'function' || typeof Blob !== 'function') return null;
  try {
    return await createImageBitmap(new Blob([jpegBytes], { type: 'image/jpeg' }));
  } catch {
    return null;
  }
}

/**
 * Translucent ghost-take overlay controller for `/record`.
 * Renders an existing take in the same calibrated room (`tilt`/`roll`), syncs playback
 * with record start/stop, and stays excluded from `.knct` recording and `/program` output.
 */
export function createGhostGuide({
  scene = null,
  fetchFn = globalThis.fetch?.bind(globalThis),
  decodeJpeg = defaultDecodeJpeg,
  opacity = GHOST_DEFAULT_OPACITY,
  maxCachedFrames = 24,
  loop = true,
  onFrameBound = null,
} = {}) {
  const clampOpacity = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : GHOST_DEFAULT_OPACITY));

  const depthTex = new THREE.DataTexture(
    new Uint16Array(POINTS),
    DEPTH_W,
    DEPTH_H,
    THREE.RedIntegerFormat,
    THREE.UnsignedShortType,
  );
  depthTex.internalFormat = 'R16UI';
  depthTex.minFilter = THREE.NearestFilter;
  depthTex.magFilter = THREE.NearestFilter;
  depthTex.generateMipmaps = false;
  depthTex.needsUpdate = true;

  const colorTex = new THREE.Texture();
  colorTex.colorSpace = THREE.SRGBColorSpace;
  colorTex.minFilter = THREE.LinearFilter;
  colorTex.magFilter = THREE.LinearFilter;
  colorTex.generateMipmaps = false;

  const uniforms = {
    depthTex: { value: depthTex },
    colorTex: { value: colorTex },
    hasColor: { value: 0 },
    focal: { value: new THREE.Vector2(366, 366) },
    center: { value: new THREE.Vector2(256, 212) },
    resolution: { value: new THREE.Vector2(DEPTH_W, DEPTH_H) },
    bufferHeight: { value: 1080 },
    pointCeiling: { value: 64 },
    lensReference: { value: projectionScaleForVerticalFov(DEFAULT_FOV_DEG) },
    pointSize: { value: 8 },
    opacity: { value: clampOpacity(opacity) },
    nearClip: { value: CLIP_NEAR_DEFAULT },
    farClip: { value: CLIP_FAR_DEFAULT },
    cropL: { value: -CROP_LIMIT },
    cropR: { value: CROP_LIMIT },
    cropB: { value: -CROP_LIMIT },
    cropT: { value: CROP_LIMIT },
    cropOn: { value: 1 },
    tint: { value: new THREE.Color(0.32, 0.88, 1.0) },
    tintMix: { value: 0.35 },
  };

  const geometry = makePixelGeometry();
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms,
    vertexShader: GHOST_VERTEX_SHADER,
    fragmentShader: GHOST_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
  });

  const points = new THREE.Points(geometry, material);
  points.name = 'ghostGuidePoints';
  points.frustumCulled = false;

  const group = new THREE.Group();
  group.name = 'ghostGuide';
  group.visible = false;
  // Explicit marker so `/program` and export render passes can skip guide geometry.
  group.userData = { ghostGuide: true, excludeFromProgram: true };
  group.add(points);
  if (scene) scene.add(group);

  let generation = 0;
  let activeTake = null;
  let times = [];
  let durationSec = 0;
  let playing = false;
  let syncWithRecord = true;
  let loopPlayback = Boolean(loop);
  let visibleAllowed = true;
  let programOutputActive = false;
  let startWallSec = 0;
  let elapsedSec = 0;
  let boundIndex = -1;
  let desiredIndex = 0;
  let lastRecordedTakeId = null;

  const cache = new Map();
  const inflight = new Map();

  const updateVisibility = () => {
    group.visible = Boolean(activeTake && visibleAllowed && !programOutputActive);
  };

  const closeBitmap = (bitmap) => {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  };

  const clearCache = () => {
    for (const entry of cache.values()) closeBitmap(entry.bitmap);
    cache.clear();
    inflight.clear();
    colorTex.image = null;
    uniforms.hasColor.value = 0;
    depthTex.image.data.fill(0);
    depthTex.needsUpdate = true;
    boundIndex = -1;
  };

  const trimCache = () => {
    while (cache.size > maxCachedFrames) {
      let dropped = false;
      for (const [key, entry] of cache.entries()) {
        if (key === boundIndex) continue;
        closeBitmap(entry.bitmap);
        cache.delete(key);
        dropped = true;
        break;
      }
      if (!dropped) break;
    }
  };

  const bindFrame = (index, entry) => {
    depthTex.image.data.set(entry.depth);
    depthTex.needsUpdate = true;
    if (entry.bitmap) {
      colorTex.image = entry.bitmap;
      colorTex.needsUpdate = true;
      uniforms.hasColor.value = 1;
    } else {
      uniforms.hasColor.value = 0;
    }
    boundIndex = index;
    if (typeof onFrameBound === 'function') onFrameBound(index);
  };

  const ensureFrame = (index, gen = generation) => {
    if (!activeTake || index < 0 || index >= times.length) return Promise.resolve(null);
    if (cache.has(index)) {
      const hit = cache.get(index);
      cache.delete(index);
      cache.set(index, hit);
      return Promise.resolve(hit);
    }
    if (inflight.has(index)) return inflight.get(index);

    const url = `/capture/${encodeURIComponent(activeTake.hash)}/frame/${index}`;
    const task = (async () => {
      const res = await fetchFn(url);
      if (!res.ok) throw new Error(`ghost frame ${index}: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const parsed = parseCaptureFrame(buf);
      const bitmap = parsed.jpeg ? await decodeJpeg(parsed.jpeg) : null;
      if (gen !== generation) {
        closeBitmap(bitmap);
        return null;
      }
      const entry = { depth: parsed.depth, bitmap, stampMs: parsed.stampMs };
      cache.set(index, entry);
      trimCache();
      if (index === desiredIndex && boundIndex !== index) {
        bindFrame(index, entry);
      }
      return entry;
    })().finally(() => {
      if (inflight.get(index) === task) inflight.delete(index);
    });

    inflight.set(index, task);
    return task;
  };

  async function listTakes() {
    if (typeof fetchFn !== 'function') {
      throw new Error('fetch is unavailable for listing library takes');
    }
    const res = await fetchFn('/library/takes');
    const body = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(body?.takes)) {
      throw new Error(body?.error ?? `failed to list takes: HTTP ${res.status}`);
    }
    return body.takes
      .filter((t) => t && t.openable && !t.recording && typeof t.hash === 'string' && t.hash.length > 0)
      .map((t) => ({
        id: t.id,
        hash: t.hash,
        frames: t.frames,
        durationSec: t.durationSec,
      }));
  }

  async function loadTake({ id, hash }) {
    if (typeof id !== 'string' || !id || typeof hash !== 'string' || !hash) {
      throw new Error('loadTake requires { id, hash }');
    }
    if (typeof fetchFn !== 'function') {
      throw new Error('fetch is unavailable for loading ghost take');
    }
    const gen = ++generation;
    playing = false;
    elapsedSec = 0;
    desiredIndex = 0;
    clearCache();

    const [helloRes, indexRes] = await Promise.all([
      fetchFn(`/capture/${encodeURIComponent(hash)}/hello`),
      fetchFn(`/capture/${encodeURIComponent(hash)}/index`),
    ]);
    if (!helloRes.ok) {
      throw new Error(`take ${id} carries no sensor hello (HTTP ${helloRes.status})`);
    }
    if (!indexRes.ok) {
      throw new Error(`take ${id} index unavailable (HTTP ${indexRes.status})`);
    }
    const [hello, index] = await Promise.all([helloRes.json(), indexRes.json()]);
    if (gen !== generation) return null;

    const wrongFormat = captureFormatRefusal(`take ${id}`, hello.format ?? null);
    if (wrongFormat) throw new Error(wrongFormat);
    const validHello = hello.fx > 0 && hello.fy > 0
      && hello.cx > 0 && hello.cx < DEPTH_W
      && hello.cy > 0 && hello.cy < DEPTH_H;
    if (!validHello) {
      throw new Error(`take ${id} has invalid intrinsics: ${JSON.stringify(hello)}`);
    }
    if (index.hash !== hash) {
      throw new Error(`take ${id} answered as ${index.hash}, expected ${hash}`);
    }
    const stamps = index?.frames?.stampMs;
    if (!Array.isArray(stamps) || stamps.length < 2) {
      throw new Error(`take ${id} needs at least 2 frames, got ${stamps?.length ?? 0}`);
    }

    times = sourceTimes(stamps);
    durationSec = times[times.length - 1];
    activeTake = { id, hash, hello, frames: times.length, durationSec };
    uniforms.focal.value.set(hello.fx, hello.fy);
    uniforms.center.value.set(hello.cx, hello.cy);
    updateVisibility();

    const first = await ensureFrame(0, gen);
    if (gen === generation && first) bindFrame(0, first);
    return { ...activeTake };
  }

  function unload() {
    generation++;
    activeTake = null;
    times = [];
    durationSec = 0;
    playing = false;
    elapsedSec = 0;
    desiredIndex = 0;
    clearCache();
    updateVisibility();
  }

  function setLevelling(tilt, roll) {
    tiltQuaternion(tilt, roll, group.quaternion);
  }

  function setCrop({ crop, near, far, left, right, bottom, top } = {}) {
    if (crop !== undefined) uniforms.cropOn.value = crop ? 1 : 0;
    if (Number.isFinite(near)) uniforms.nearClip.value = near;
    if (Number.isFinite(far)) uniforms.farClip.value = far;
    if (Number.isFinite(left)) uniforms.cropL.value = left;
    if (Number.isFinite(right)) uniforms.cropR.value = right;
    if (Number.isFinite(bottom)) uniforms.cropB.value = bottom;
    if (Number.isFinite(top)) uniforms.cropT.value = top;
  }

  function setOpacity(next) {
    uniforms.opacity.value = clampOpacity(next);
  }

  function setSyncWithRecord(enabled) {
    syncWithRecord = Boolean(enabled);
  }

  function setLoop(enabled) {
    loopPlayback = Boolean(enabled);
  }

  function setVisible(visible) {
    visibleAllowed = Boolean(visible);
    updateVisibility();
  }

  /** Hides the ghost cloud while `/program` or an export pass renders, then restores it. */
  function setProgramOutputActive(active) {
    programOutputActive = Boolean(active);
    updateVisibility();
  }

  function setViewport({ bufferHeight, pointCeiling, lensReference, pointSize } = {}) {
    if (Number.isFinite(bufferHeight) && bufferHeight > 0) uniforms.bufferHeight.value = bufferHeight;
    if (Number.isFinite(pointCeiling) && pointCeiling > 0) uniforms.pointCeiling.value = pointCeiling;
    if (Number.isFinite(lensReference) && lensReference > 0) uniforms.lensReference.value = lensReference;
    if (Number.isFinite(pointSize) && pointSize > 0) uniforms.pointSize.value = pointSize;
  }

  function seek(sec) {
    if (!activeTake) return -1;
    elapsedSec = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const idx = selectGhostFrameIndex(times, elapsedSec, loopPlayback);
    desiredIndex = idx;
    const hit = cache.get(idx);
    if (hit && boundIndex !== idx) {
      bindFrame(idx, hit);
    } else if (!hit) {
      void ensureFrame(idx).catch(() => {});
    }
    return idx;
  }

  function play(nowSec = 0) {
    if (!activeTake) return;
    playing = true;
    startWallSec = nowSec - elapsedSec;
  }

  function pause() {
    playing = false;
  }

  function onRecordStart(nowSec = 0) {
    if (!syncWithRecord || !activeTake) return;
    elapsedSec = 0;
    startWallSec = nowSec;
    playing = true;
    seek(0);
  }

  function onRecordStop(recordedTakeId = null) {
    if (typeof recordedTakeId === 'string' && recordedTakeId.trim()) {
      lastRecordedTakeId = recordedTakeId.trim();
    }
    if (!syncWithRecord) return;
    playing = false;
    if (activeTake) seek(0);
  }

  function update(nowSec) {
    if (!activeTake || !playing) {
      return { dirty: false, frameIndex: boundIndex, elapsedSec };
    }
    elapsedSec = Math.max(0, nowSec - startWallSec);
    if (!loopPlayback && elapsedSec >= durationSec) {
      elapsedSec = durationSec;
      playing = false;
    }
    const idx = selectGhostFrameIndex(times, elapsedSec, loopPlayback);
    desiredIndex = idx;
    let dirty = false;
    const hit = cache.get(idx);
    if (hit) {
      if (boundIndex !== idx) {
        bindFrame(idx, hit);
        dirty = true;
      }
    } else {
      void ensureFrame(idx).catch(() => {});
    }
    // Prefetch next frame so playback stays smooth without stalling on single fetches.
    const nextIdx = idx + 1 < times.length ? idx + 1 : (loopPlayback ? 0 : -1);
    if (nextIdx >= 0 && !cache.has(nextIdx) && !inflight.has(nextIdx)) {
      void ensureFrame(nextIdx).catch(() => {});
    }
    return { dirty, frameIndex: boundIndex, elapsedSec };
  }

  function getState() {
    return {
      loaded: activeTake !== null,
      takeId: activeTake?.id ?? null,
      hash: activeTake?.hash ?? null,
      frames: activeTake?.frames ?? 0,
      durationSec,
      frameIndex: boundIndex,
      playing,
      opacity: uniforms.opacity.value,
      syncWithRecord,
      loop: loopPlayback,
      visible: group.visible,
      lastRecordedTakeId,
    };
  }

  function dispose() {
    unload();
    group.removeFromParent();
    geometry.dispose();
    material.dispose();
    depthTex.dispose();
    colorTex.dispose();
  }

  return {
    group,
    isGuideOnly: true,
    listTakes,
    loadTake,
    unload,
    setLevelling,
    setCrop,
    setOpacity,
    setSyncWithRecord,
    setLoop,
    setVisible,
    setProgramOutputActive,
    setViewport,
    seek,
    play,
    pause,
    onRecordStart,
    onRecordStop,
    update,
    getState,
    dispose,
  };
}

/**
 * Renders plain `/record` controls for the ghost guide: take selector, opacity slider,
 * record sync toggle, preview play toggle, and "Open both in Editor" button.
 */
export function createGhostGuideControls(ctx = {}) {
  const {
    container = null,
    guide,
    doc = globalThis.document,
    nowSec = () => (typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000),
    onRequestRedraw = () => {},
    onOpenEditor = null,
    getRecordedTakeId = null,
  } = ctx;

  if (!guide) throw new Error('createGhostGuideControls requires a guide controller');
  if (!doc) throw new Error('createGhostGuideControls requires a document');

  const root = doc.createElement('section');
  root.className = 'ghost-guide-controls';
  root.dataset.surface = 'ghost-guide';

  const makeOption = (label, value) => {
    const opt = doc.createElement('option');
    opt.textContent = label;
    opt.value = value;
    return opt;
  };

  const takeRow = doc.createElement('div');
  takeRow.className = 'ghost-guide-row';
  const takeLabel = doc.createElement('label');
  takeLabel.textContent = 'Ghost take';
  const select = doc.createElement('select');
  select.name = 'ghostTake';
  select.append(makeOption('None', ''));
  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.textContent = 'Refresh';
  takeLabel.append(select);
  takeRow.append(takeLabel, refreshBtn);

  const opacityRow = doc.createElement('label');
  opacityRow.className = 'ghost-guide-row';
  const opacityText = doc.createElement('span');
  opacityText.textContent = 'Opacity';
  const opacityInput = doc.createElement('input');
  opacityInput.type = 'range';
  opacityInput.min = '0';
  opacityInput.max = '1';
  opacityInput.step = '0.01';
  const opacityOut = doc.createElement('output');
  opacityRow.append(opacityText, opacityInput, opacityOut);

  const syncRow = doc.createElement('label');
  syncRow.className = 'ghost-guide-row';
  const syncInput = doc.createElement('input');
  syncInput.type = 'checkbox';
  const syncText = doc.createElement('span');
  syncText.textContent = 'Sync with record';
  syncRow.append(syncInput, syncText);

  const actionsRow = doc.createElement('div');
  actionsRow.className = 'ghost-guide-actions';
  const playBtn = doc.createElement('button');
  playBtn.type = 'button';
  playBtn.textContent = 'Play ghost';
  const openBothBtn = doc.createElement('button');
  openBothBtn.type = 'button';
  openBothBtn.textContent = 'Open both in Editor';
  actionsRow.append(playBtn, openBothBtn);

  const status = doc.createElement('span');
  status.className = 'ghost-guide-status';
  status.setAttribute('role', 'status');

  root.append(takeRow, opacityRow, syncRow, actionsRow, status);
  if (container) container.append(root);

  let takesByHash = new Map();

  const currentRecordedId = () => {
    const fromGetter = typeof getRecordedTakeId === 'function' ? getRecordedTakeId() : null;
    return fromGetter || guide.getState().lastRecordedTakeId || null;
  };

  function sync(errorText = '') {
    const state = guide.getState();
    opacityInput.value = state.opacity.toFixed(2);
    opacityOut.value = `${Math.round(state.opacity * 100)}%`;
    syncInput.checked = state.syncWithRecord;
    playBtn.disabled = !state.loaded;
    playBtn.textContent = state.playing ? 'Pause ghost' : 'Play ghost';
    const recordedId = currentRecordedId();
    openBothBtn.disabled = !(state.loaded && recordedId);
    if (errorText) {
      status.textContent = errorText;
    } else if (state.loaded) {
      status.textContent = `${state.durationSec.toFixed(1)}s · ${state.frames}f`;
    } else {
      status.textContent = '';
    }
  }

  async function refreshTakes() {
    refreshBtn.disabled = true;
    try {
      const list = await guide.listTakes();
      const prev = select.value;
      takesByHash = new Map(list.map((t) => [t.hash, t]));
      select.replaceChildren(
        makeOption('None', ''),
        ...list.map((t) => makeOption(`${t.id} (${t.durationSec.toFixed(1)}s)`, t.hash)),
      );
      if (prev && takesByHash.has(prev)) select.value = prev;
      sync();
    } catch (err) {
      sync(err.message);
    } finally {
      refreshBtn.disabled = false;
    }
  }

  const onSelectChange = async () => {
    const hash = select.value;
    if (!hash) {
      guide.unload();
      sync();
      onRequestRedraw();
      return;
    }
    const take = takesByHash.get(hash);
    if (!take) return;
    select.disabled = true;
    status.textContent = 'Loading…';
    try {
      await guide.loadTake({ id: take.id, hash: take.hash });
      sync();
      onRequestRedraw();
    } catch (err) {
      select.value = '';
      sync(err.message);
    } finally {
      select.disabled = false;
    }
  };

  const onOpacityInput = () => {
    guide.setOpacity(Number(opacityInput.value));
    sync();
    onRequestRedraw();
  };

  const onSyncChange = () => {
    guide.setSyncWithRecord(syncInput.checked);
    sync();
  };

  const onPlayClick = () => {
    const state = guide.getState();
    if (!state.loaded) return;
    if (state.playing) guide.pause();
    else guide.play(nowSec());
    sync();
    onRequestRedraw();
  };

  const onOpenBothClick = () => {
    const state = guide.getState();
    const recordedId = currentRecordedId();
    if (!state.loaded || !recordedId) return;
    const url = buildEditorPairUrl(state.takeId, recordedId);
    if (typeof onOpenEditor === 'function') onOpenEditor(url);
    else if (globalThis.location) globalThis.location.assign(url);
  };

  select.addEventListener('change', onSelectChange);
  refreshBtn.addEventListener('click', refreshTakes);
  opacityInput.addEventListener('input', onOpacityInput);
  syncInput.addEventListener('change', onSyncChange);
  playBtn.addEventListener('click', onPlayClick);
  openBothBtn.addEventListener('click', onOpenBothClick);

  sync();

  function dispose() {
    select.removeEventListener('change', onSelectChange);
    refreshBtn.removeEventListener('click', refreshTakes);
    opacityInput.removeEventListener('input', onOpacityInput);
    syncInput.removeEventListener('change', onSyncChange);
    playBtn.removeEventListener('click', onPlayClick);
    openBothBtn.removeEventListener('click', onOpenBothClick);
    root.remove();
  }

  return {
    element: root,
    refreshTakes,
    sync,
    dispose,
  };
}
