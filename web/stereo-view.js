// Stereoscopic 3D camera math and renderer wrapper: anaglyph (red/cyan colorMask),
// side-by-side split, and cross-eye split with off-axis asymmetric frustums.

import * as THREE from 'three';

export const STEREO_MODES = Object.freeze(['off', 'anaglyph', 'sbs', 'crosseye']);

export const STEREO_DEFAULTS = Object.freeze({
  mode: 'off',
  ipd: 0.064,
  convergence: 2.5,
});

const readVec3 = (v, fallback) => {
  if (!v) return fallback;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  }
  return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
};

const readQuat = (q) => {
  if (!q) return [0, 0, 0, 1];
  const raw = (Array.isArray(q) || ArrayBuffer.isView(q))
    ? [Number(q[0]) || 0, Number(q[1]) || 0, Number(q[2]) || 0, Number(q[3]) || 0]
    : [Number(q.x) || 0, Number(q.y) || 0, Number(q.z) || 0, Number(q.w) || 0];
  const len = Math.hypot(raw[0], raw[1], raw[2], raw[3]);
  if (len <= 1e-12) return [0, 0, 0, 1];
  return [raw[0] / len, raw[1] / len, raw[2] / len, raw[3] / len];
};

/** Local +X axis rotated into world space by unit quaternion [x, y, z, w]. */
function rightAxisFromQuat(q) {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y + w * z),
    2 * (x * z - w * y),
  ];
}

/** Column-major OpenGL / Three.js perspective projection matrix from asymmetric frustum bounds. */
function makePerspectiveMatrix(left, right, top, bottom, near, far) {
  const m = new Float32Array(16);
  const w = right - left;
  const h = top - bottom;
  const d = far - near;
  m[0] = (2 * near) / w;
  m[5] = (2 * near) / h;
  m[8] = (right + left) / w;
  m[9] = (top + bottom) / h;
  m[10] = -(far + near) / d;
  m[11] = -1;
  m[14] = -(2 * far * near) / d;
  return m;
}

/**
 * Pure off-axis stereo eye computation: translates left/right eyes by +/- ipd/2 along the
 * camera's right vector and shifts each frustum so zero horizontal parallax lands at `convergence`.
 * Accepts either a Three.js PerspectiveCamera or a plain `{ position, quaternion, fov, aspect, near, far }`.
 */
export function computeStereoCameras(
  camera,
  ipd = STEREO_DEFAULTS.ipd,
  convergence = STEREO_DEFAULTS.convergence,
  options = {},
) {
  if (!camera || typeof camera !== 'object') {
    throw new TypeError('computeStereoCameras requires a camera object');
  }
  const sep = Number(ipd);
  const focus = Number(convergence);
  if (!Number.isFinite(sep) || sep < 0) {
    throw new RangeError(`ipd must be a finite number >= 0, got ${ipd}`);
  }
  if (!Number.isFinite(focus) || focus <= 0) {
    throw new RangeError(`convergence must be a finite number > 0, got ${convergence}`);
  }

  const pos = readVec3(camera.position, [0, 0, 0]);
  const quat = readQuat(camera.quaternion);
  const fov = Number.isFinite(camera.fov) && camera.fov > 0 ? camera.fov : 50;
  const baseAspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 16 / 9;
  const aspectScale = Number.isFinite(options.aspectScale) && options.aspectScale > 0
    ? options.aspectScale
    : 1;
  const aspect = baseAspect * aspectScale;
  const near = Number.isFinite(camera.near) && camera.near > 0 ? camera.near : 0.05;
  const far = Number.isFinite(camera.far) && camera.far > near ? camera.far : 60;

  const right = rightAxisFromQuat(quat);
  const halfSep = sep * 0.5;

  const top = near * Math.tan((fov * Math.PI) / 360);
  const bottom = -top;
  const halfW = top * aspect;
  // Asymmetric frustum shift aligns optical axes on the convergence plane without toe-in keystone.
  const shift = (halfSep * near) / focus;

  const leftFrustum = {
    left: -halfW + shift,
    right: halfW + shift,
    top,
    bottom,
    near,
    far,
  };
  const rightFrustum = {
    left: -halfW - shift,
    right: halfW - shift,
    top,
    bottom,
    near,
    far,
  };

  return {
    left: {
      position: [pos[0] - right[0] * halfSep, pos[1] - right[1] * halfSep, pos[2] - right[2] * halfSep],
      quaternion: [...quat],
      fov,
      aspect,
      near,
      far,
      frustum: leftFrustum,
      projectionMatrix: makePerspectiveMatrix(
        leftFrustum.left, leftFrustum.right, leftFrustum.top, leftFrustum.bottom, near, far,
      ),
    },
    right: {
      position: [pos[0] + right[0] * halfSep, pos[1] + right[1] * halfSep, pos[2] + right[2] * halfSep],
      quaternion: [...quat],
      fov,
      aspect,
      near,
      far,
      frustum: rightFrustum,
      projectionMatrix: makePerspectiveMatrix(
        rightFrustum.left, rightFrustum.right, rightFrustum.top, rightFrustum.bottom, near, far,
      ),
    },
    ipd: sep,
    convergence: focus,
  };
}

function applyEyeCamera(target, eye) {
  target.position.set(eye.position[0], eye.position[1], eye.position[2]);
  target.quaternion.set(eye.quaternion[0], eye.quaternion[1], eye.quaternion[2], eye.quaternion[3]);
  target.fov = eye.fov;
  target.aspect = eye.aspect;
  target.near = eye.near;
  target.far = eye.far;
  target.updateMatrix();
  target.matrixWorld.copy(target.matrix);
  target.matrixWorldInverse.copy(target.matrixWorld).invert();
  target.projectionMatrix.fromArray(eye.projectionMatrix);
  target.projectionMatrixInverse.copy(target.projectionMatrix).invert();
}

/**
 * Wraps a Three.js renderer and scene for stereoscopic playback in anaglyph, side-by-side, or
 * cross-eye mode while preserving renderer state across frames.
 */
export function createStereoView(renderer, scene, initial = {}) {
  let mode = STEREO_DEFAULTS.mode;
  let ipd = STEREO_DEFAULTS.ipd;
  let convergence = STEREO_DEFAULTS.convergence;

  const leftCam = new THREE.PerspectiveCamera();
  const rightCam = new THREE.PerspectiveCamera();
  leftCam.matrixAutoUpdate = false;
  rightCam.matrixAutoUpdate = false;

  const size = new THREE.Vector2();
  const savedViewport = new THREE.Vector4();
  const savedScissor = new THREE.Vector4();

  const setMode = (next) => {
    if (!STEREO_MODES.includes(next)) {
      throw new RangeError(`unknown stereo mode ${JSON.stringify(next)}; expected ${STEREO_MODES.join(', ')}`);
    }
    mode = next;
  };

  const setIpd = (metres) => {
    const v = Number(metres);
    if (!Number.isFinite(v) || v < 0) {
      throw new RangeError(`ipd must be a finite number >= 0, got ${metres}`);
    }
    ipd = v;
  };

  const setConvergence = (metres) => {
    const v = Number(metres);
    if (!Number.isFinite(v) || v <= 0) {
      throw new RangeError(`convergence must be a finite number > 0, got ${metres}`);
    }
    convergence = v;
  };

  const configure = (patch = {}) => {
    if (patch.mode !== undefined) setMode(patch.mode);
    if (patch.ipd !== undefined) setIpd(patch.ipd);
    if (patch.convergence !== undefined) setConvergence(patch.convergence);
  };

  configure(initial);

  const render = (camera, renderTarget = undefined) => {
    const prevTarget = renderTarget !== undefined ? renderer.getRenderTarget() : null;
    if (renderTarget !== undefined) renderer.setRenderTarget(renderTarget);

    try {
      if (mode === 'off') {
        renderer.render(scene, camera);
        return;
      }

      if (camera.updateMatrixWorld) camera.updateMatrixWorld();
      const isSplit = mode === 'sbs' || mode === 'crosseye';
      const stereo = computeStereoCameras(camera, ipd, convergence, {
        aspectScale: isSplit ? 0.5 : 1,
      });
      applyEyeCamera(leftCam, stereo.left);
      applyEyeCamera(rightCam, stereo.right);

      const prevAutoClear = renderer.autoClear;
      const prevScissorTest = renderer.getScissorTest ? renderer.getScissorTest() : false;
      if (renderer.getViewport) renderer.getViewport(savedViewport);
      if (renderer.getScissor) renderer.getScissor(savedScissor);

      if (mode === 'anaglyph') {
        const gl = renderer.getContext();
        renderer.autoClear = false;
        try {
          gl.colorMask(true, true, true, true);
          renderer.clear(true, true, true);

          // Left eye into red channel, right eye into cyan (green + blue).
          gl.colorMask(true, false, false, true);
          renderer.render(scene, leftCam);

          renderer.clearDepth();

          gl.colorMask(false, true, true, true);
          renderer.render(scene, rightCam);
        } finally {
          gl.colorMask(true, true, true, true);
          renderer.autoClear = prevAutoClear;
        }
        return;
      }

      // Split stereo: side-by-side (L|R) or cross-eye (R|L).
      renderer.getSize(size);
      const width = Math.max(2, Math.floor(size.x));
      const height = Math.max(1, Math.floor(size.y));
      const halfW = Math.floor(width / 2);
      const leftEye = mode === 'crosseye' ? rightCam : leftCam;
      const rightEye = mode === 'crosseye' ? leftCam : rightCam;

      renderer.autoClear = false;
      try {
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, width, height);
        renderer.clear(true, true, true);

        renderer.setScissorTest(true);
        renderer.setViewport(0, 0, halfW, height);
        renderer.setScissor(0, 0, halfW, height);
        renderer.render(scene, leftEye);

        renderer.setViewport(halfW, 0, width - halfW, height);
        renderer.setScissor(halfW, 0, width - halfW, height);
        renderer.render(scene, rightEye);
      } finally {
        renderer.setScissorTest(prevScissorTest);
        if (renderer.getViewport) renderer.setViewport(savedViewport);
        if (renderer.getScissor) renderer.setScissor(savedScissor);
        renderer.autoClear = prevAutoClear;
      }
    } finally {
      if (renderTarget !== undefined) renderer.setRenderTarget(prevTarget);
    }
  };

  return {
    getMode: () => mode,
    setMode,
    getIpd: () => ipd,
    setIpd,
    getConvergence: () => convergence,
    setConvergence,
    configure,
    getState: () => ({ mode, ipd, convergence }),
    render,
  };
}
