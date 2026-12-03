// Deterministic camera choreography generators and compact Camera tab controls.

import { EASE_OUT_LINEAR, EASE_IN_LINEAR, copyHandle } from './curve.js';

export const CHOREO_MOVES = Object.freeze([
  'orbit360',
  'dollyZoom',
  'handheldDrift',
  'pendulumArc',
  'beatCuts',
]);

const DEFAULT_CENTER = [0, 0, -2.2];
const DEFAULT_START_POS = [0, 0.1, 1.6];
const DEFAULT_FOV = 50;
const HOLD_HANDLE = [[1, 0]];
const DEG = Math.PI / 180;

const roundTime = (t) => Number(t.toFixed(6));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Deterministic 32-bit PRNG (Mulberry32) yielding uniform floats in [0, 1). */
function mulberry32(seed) {
  let state = (Number(seed) | 0) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeVec3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalizeQuat(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-12) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

function alignQuat(q, prev) {
  if (!prev) return q;
  const dot = q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3];
  return dot < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

function quatMultiply(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return normalizeQuat([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

function quatFromEulerXYZ(rx, ry, rz) {
  const cx = Math.cos(rx / 2);
  const sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2);
  const sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2);
  const sz = Math.sin(rz / 2);
  return normalizeQuat([
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ]);
}

/**
 * Unit quaternion orienting a right-handed camera (looking down `-Z`, `+Y` up) at `eye` toward
 * `target`, matching `THREE.PerspectiveCamera.lookAt`.
 */
function lookAtQuaternion(eye, target, up = [0, 1, 0]) {
  const dz = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
  if (Math.hypot(dz[0], dz[1], dz[2]) < 1e-9) return [0, 0, 0, 1];
  const z = normalizeVec3(dz);
  let x = cross3(up, z);
  if (Math.hypot(x[0], x[1], x[2]) < 1e-6) {
    const fallback = Math.abs(z[2]) < 0.9 ? [0, 0, -1] : [1, 0, 0];
    x = cross3(fallback, z);
  }
  x = normalizeVec3(x);
  const y = cross3(z, x);

  const m11 = x[0]; const m12 = y[0]; const m13 = z[0];
  const m21 = x[1]; const m22 = y[1]; const m23 = z[1];
  const m31 = x[2]; const m32 = y[2]; const m33 = z[2];
  const trace = m11 + m22 + m33;

  let qx; let qy; let qz; let qw;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    qw = 0.25 / s;
    qx = (m32 - m23) * s;
    qy = (m13 - m31) * s;
    qz = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
    qw = (m32 - m23) / s;
    qx = 0.25 * s;
    qy = (m12 + m21) / s;
    qz = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
    qw = (m13 - m31) / s;
    qx = (m12 + m21) / s;
    qy = 0.25 * s;
    qz = (m23 + m32) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = (m13 + m31) / s;
    qy = (m23 + m32) / s;
    qz = 0.25 * s;
  }
  return normalizeQuat([qx, qy, qz, qw]);
}

function makeKey(t, position, quaternion, fov, easeOut = EASE_OUT_LINEAR, easeIn = EASE_IN_LINEAR) {
  return {
    t: roundTime(t),
    value: {
      position: [position[0], position[1], position[2]],
      quaternion: [quaternion[0], quaternion[1], quaternion[2], quaternion[3]],
      fov,
    },
    easeOut: copyHandle(easeOut),
    easeIn: copyHandle(easeIn),
  };
}

/**
 * Generates a smooth 360-degree horizontal orbit around `center` starting at `startPos`.
 */
export function generateOrbit360({
  center = DEFAULT_CENTER,
  startPos = DEFAULT_START_POS,
  fov = DEFAULT_FOV,
  startSec = 0,
  durationSec = 8,
  steps = 16,
  turns = 1,
} = {}) {
  const n = Math.max(2, Math.round(Number.isFinite(steps) ? steps : 16));
  const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 8);
  const t0 = Number.isFinite(startSec) ? startSec : 0;
  const lensFov = clamp(Number.isFinite(fov) ? fov : DEFAULT_FOV, 5, 140);
  const spinTurns = Number.isFinite(turns) ? turns : 1;

  const dx = startPos[0] - center[0];
  const dy = startPos[1] - center[1];
  const dz = startPos[2] - center[2];
  const radius = Math.hypot(dx, dz) || 1;
  const a0 = Math.atan2(dx, dz);

  const keys = [];
  let prevQ = null;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const angle = a0 + spinTurns * 2 * Math.PI * u;
    const pos = [
      center[0] + radius * Math.sin(angle),
      center[1] + dy,
      center[2] + radius * Math.cos(angle),
    ];
    const q = alignQuat(lookAtQuaternion(pos, center), prevQ);
    prevQ = q;
    keys.push(makeKey(t0 + u * dur, pos, q, lensFov));
  }
  return keys;
}

/**
 * Generates a Hitchcock Vertigo dolly zoom preserving `distance(pos, center) * tan(fov / 2)`
 * constant across every keyframe while perspective foreshortening warps.
 */
export function generateDollyZoom({
  center = DEFAULT_CENTER,
  startPos = DEFAULT_START_POS,
  startFov = 50,
  endFov = 24,
  startSec = 0,
  durationSec = 4,
  steps = 12,
} = {}) {
  const n = Math.max(2, Math.round(Number.isFinite(steps) ? steps : 12));
  const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 4);
  const t0 = Number.isFinite(startSec) ? startSec : 0;
  const fovA = clamp(Number.isFinite(startFov) ? startFov : 50, 5, 140);
  const fovB = clamp(Number.isFinite(endFov) ? endFov : 24, 5, 140);

  const raw = [startPos[0] - center[0], startPos[1] - center[1], startPos[2] - center[2]];
  const d0 = Math.hypot(raw[0], raw[1], raw[2]) || 1;
  const axis = Math.hypot(raw[0], raw[1], raw[2]) > 1e-8 ? [raw[0] / d0, raw[1] / d0, raw[2] / d0] : [0, 0, 1];
  const halfHeightConst = d0 * Math.tan((fovA * Math.PI) / 360);

  const keys = [];
  let prevQ = null;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const fov = fovA + (fovB - fovA) * u;
    const dist = halfHeightConst / Math.tan((fov * Math.PI) / 360);
    const pos = [
      center[0] + axis[0] * dist,
      center[1] + axis[1] * dist,
      center[2] + axis[2] * dist,
    ];
    const q = alignQuat(lookAtQuaternion(pos, center), prevQ);
    prevQ = q;
    keys.push(makeKey(t0 + u * dur, pos, q, fov));
  }
  return keys;
}

/**
 * Generates organic multi-octave handheld breathing around `basePose`.
 */
export function generateHandheldDrift({
  basePose = { position: DEFAULT_START_POS, quaternion: lookAtQuaternion(DEFAULT_START_POS, DEFAULT_CENTER), fov: DEFAULT_FOV },
  startSec = 0,
  durationSec = 6,
  steps = 18,
  amplitudeM = 0.08,
  rotDeg = 2.5,
  seed = 1,
} = {}) {
  const n = Math.max(2, Math.round(Number.isFinite(steps) ? steps : 18));
  const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 6);
  const t0 = Number.isFinite(startSec) ? startSec : 0;
  const amp = Math.max(0, Number.isFinite(amplitudeM) ? amplitudeM : 0.08);
  const rotRad = Math.max(0, Number.isFinite(rotDeg) ? rotDeg : 2.5) * DEG;
  const basePos = basePose?.position ?? DEFAULT_START_POS;
  const baseQuat = normalizeQuat(basePose?.quaternion ?? lookAtQuaternion(basePos, DEFAULT_CENTER));
  const fov = clamp(Number.isFinite(basePose?.fov) ? basePose.fov : DEFAULT_FOV, 5, 140);

  const rng = mulberry32(seed);
  const freqs = [1.0, 2.3, 4.7];
  const weights = [0.55, 0.30, 0.15];
  const phases = Array.from({ length: 6 }, () => freqs.map(() => rng() * Math.PI * 2));

  const octaveWave = (channel, u) => {
    let sum = 0;
    for (let k = 0; k < freqs.length; k++) {
      sum += weights[k] * Math.sin(2 * Math.PI * freqs[k] * u + phases[channel][k]);
    }
    return sum;
  };

  const keys = [];
  let prevQ = null;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const pos = [
      basePos[0] + octaveWave(0, u) * amp,
      basePos[1] + octaveWave(1, u) * amp * 0.75,
      basePos[2] + octaveWave(2, u) * amp * 0.6,
    ];
    const qDelta = quatFromEulerXYZ(
      octaveWave(3, u) * rotRad,
      octaveWave(4, u) * rotRad,
      octaveWave(5, u) * rotRad * 0.6,
    );
    const q = alignQuat(quatMultiply(baseQuat, qDelta), prevQ);
    prevQ = q;
    keys.push(makeKey(t0 + u * dur, pos, q, fov));
  }
  return keys;
}

/**
 * Generates a sinusoidal pendulum sweep of total angular width `arcDeg` around `center`.
 */
export function generatePendulumArc({
  center = DEFAULT_CENTER,
  startPos = DEFAULT_START_POS,
  fov = DEFAULT_FOV,
  startSec = 0,
  durationSec = 6,
  arcDeg = 60,
  steps = 16,
} = {}) {
  const n = Math.max(2, Math.round(Number.isFinite(steps) ? steps : 16));
  const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 6);
  const t0 = Number.isFinite(startSec) ? startSec : 0;
  const lensFov = clamp(Number.isFinite(fov) ? fov : DEFAULT_FOV, 5, 140);
  const halfArc = ((Number.isFinite(arcDeg) ? arcDeg : 60) * DEG) / 2;

  const dx = startPos[0] - center[0];
  const dy = startPos[1] - center[1];
  const dz = startPos[2] - center[2];
  const radius = Math.hypot(dx, dz) || 1;
  const a0 = Math.atan2(dx, dz);

  const keys = [];
  let prevQ = null;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const angle = a0 + halfArc * Math.sin(2 * Math.PI * u);
    const pos = [
      center[0] + radius * Math.sin(angle),
      center[1] + dy,
      center[2] + radius * Math.cos(angle),
    ];
    const q = alignQuat(lookAtQuaternion(pos, center), prevQ);
    prevQ = q;
    keys.push(makeKey(t0 + u * dur, pos, q, lensFov));
  }
  return keys;
}

/**
 * Generates rhythmic camera cuts on `beatTimesSec` using Braindance's hold easing handles
 * (`[[1, 0]]`) so each angle locks until the next onset timestamp.
 */
export function generateBeatCuts({
  center = DEFAULT_CENTER,
  basePose = { position: DEFAULT_START_POS, quaternion: lookAtQuaternion(DEFAULT_START_POS, DEFAULT_CENTER), fov: DEFAULT_FOV },
  beatTimesSec = [],
  fovRange = [28, 65],
  seed = 1,
} = {}) {
  const sorted = (Array.isArray(beatTimesSec) ? beatTimesSec : [])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const times = [];
  for (const t of sorted) {
    if (times.length === 0 || t > times[times.length - 1] + 1e-4) times.push(t);
  }
  if (times.length === 0) return [];

  const minFov = clamp(Math.min(fovRange[0] ?? 28, fovRange[1] ?? 65), 10, 120);
  const maxFov = clamp(Math.max(fovRange[0] ?? 28, fovRange[1] ?? 65), 10, 120);
  const basePos = basePose?.position ?? DEFAULT_START_POS;
  const raw = [basePos[0] - center[0], basePos[1] - center[1], basePos[2] - center[2]];
  const baseDist = Math.hypot(raw[0], raw[1], raw[2]) || 3.8;
  const baseAz = Math.atan2(raw[0], raw[2]);

  const rng = mulberry32(seed);
  const keys = [];
  let prevAz = baseAz;

  for (let i = 0; i < times.length; i++) {
    let az;
    if (i === 0) {
      az = baseAz + (rng() - 0.5) * 30 * DEG;
    } else {
      const sign = rng() < 0.5 ? -1 : 1;
      const jump = (40 + rng() * 95) * DEG;
      az = prevAz + sign * jump;
    }
    prevAz = az;

    const elev = (-10 + rng() * 34) * DEG;
    const dist = baseDist * (0.68 + rng() * 0.64);
    const horiz = dist * Math.cos(elev);
    const pos = [
      center[0] + horiz * Math.sin(az),
      center[1] + dist * Math.sin(elev),
      center[2] + horiz * Math.cos(az),
    ];
    const q = lookAtQuaternion(pos, center);
    const fov = Number((minFov + rng() * (maxFov - minFov)).toFixed(2));
    const easeOut = i < times.length - 1 ? HOLD_HANDLE : EASE_OUT_LINEAR;
    const easeIn = i > 0 ? HOLD_HANDLE : EASE_IN_LINEAR;
    keys.push(makeKey(times[i], pos, q, fov, easeOut, easeIn));
  }
  return keys;
}

const MOVE_LABELS = Object.freeze({
  orbit360: 'Orbit 360',
  dollyZoom: 'Dolly zoom',
  handheldDrift: 'Handheld drift',
  pendulumArc: 'Pendulum arc',
  beatCuts: 'Beat cuts',
});

/**
 * Compact Camera tab choreography widget (`createChoreoControls(ctx)`).
 *
 * `ctx`: `{ container?, getCenter, getCurrentPose, getPlayheadSec?, getBeatTimesSec?, applyKeys }`.
 */
export function createChoreoControls(ctx = {}) {
  const root = document.createElement('div');
  root.className = 'choreo-widget';

  const moveRow = document.createElement('label');
  moveRow.className = 'row';
  const moveSpan = document.createElement('span');
  moveSpan.textContent = 'Move';
  const moveSelect = document.createElement('select');
  moveSelect.setAttribute('aria-label', 'Camera move');
  for (const id of CHOREO_MOVES) {
    moveSelect.appendChild(new Option(MOVE_LABELS[id], id));
  }
  moveRow.append(moveSpan, moveSelect);

  const durRow = document.createElement('label');
  durRow.className = 'row';
  const durSpan = document.createElement('span');
  durSpan.textContent = 'Duration';
  const durInput = document.createElement('input');
  durInput.type = 'range';
  durInput.min = '1';
  durInput.max = '30';
  durInput.step = '0.5';
  durInput.value = '6';
  durInput.setAttribute('aria-label', 'Move duration');
  const durOut = document.createElement('output');
  durOut.value = '6.0s';
  durRow.append(durSpan, durInput, durOut);

  const intRow = document.createElement('label');
  intRow.className = 'row';
  const intSpan = document.createElement('span');
  intSpan.textContent = 'Intensity';
  const intInput = document.createElement('input');
  intInput.type = 'range';
  intInput.min = '0.1';
  intInput.max = '1.0';
  intInput.step = '0.05';
  intInput.value = '0.5';
  intInput.setAttribute('aria-label', 'Move intensity');
  const intOut = document.createElement('output');
  intOut.value = '0.50';
  intRow.append(intSpan, intInput, intOut);

  const btnRow = document.createElement('div');
  btnRow.className = 'btnrow';
  const genBtn = document.createElement('button');
  genBtn.type = 'button';
  genBtn.textContent = 'Generate keys';
  btnRow.appendChild(genBtn);

  root.append(moveRow, durRow, intRow, btnRow);
  if (ctx.container) ctx.container.appendChild(root);

  let seed = 1;

  const updateOutputs = () => {
    durOut.value = `${Number(durInput.value).toFixed(1)}s`;
    intOut.value = Number(intInput.value).toFixed(2);
  };
  durInput.addEventListener('input', updateOutputs);
  intInput.addEventListener('input', updateOutputs);

  const generate = () => {
    const move = moveSelect.value;
    const durationSec = Number(durInput.value);
    const intensity = Number(intInput.value);
    const center = typeof ctx.getCenter === 'function' ? ctx.getCenter() : DEFAULT_CENTER;
    const pose = typeof ctx.getCurrentPose === 'function'
      ? ctx.getCurrentPose()
      : { position: DEFAULT_START_POS, quaternion: lookAtQuaternion(DEFAULT_START_POS, center), fov: DEFAULT_FOV };
    const startSec = typeof ctx.getPlayheadSec === 'function' ? ctx.getPlayheadSec() : 0;
    const startPos = pose?.position ?? DEFAULT_START_POS;
    const fov = pose?.fov ?? DEFAULT_FOV;
    const runSeed = seed++;

    let keys;
    if (move === 'orbit360') {
      keys = generateOrbit360({
        center,
        startPos,
        fov,
        startSec,
        durationSec,
        steps: Math.max(12, Math.round(16 * Math.max(1, intensity * 2))),
        turns: Number((0.25 + intensity * 1.5).toFixed(2)),
      });
    } else if (move === 'dollyZoom') {
      const targetFov = clamp(fov - (14 + intensity * 26), 14, 110);
      keys = generateDollyZoom({
        center,
        startPos,
        startFov: fov,
        endFov: targetFov,
        startSec,
        durationSec,
        steps: 14,
      });
    } else if (move === 'handheldDrift') {
      keys = generateHandheldDrift({
        basePose: pose,
        startSec,
        durationSec,
        steps: Math.max(12, Math.round(durationSec * 3)),
        amplitudeM: 0.02 + intensity * 0.18,
        rotDeg: 0.8 + intensity * 5.2,
        seed: runSeed,
      });
    } else if (move === 'pendulumArc') {
      keys = generatePendulumArc({
        center,
        startPos,
        fov,
        startSec,
        durationSec,
        arcDeg: 20 + intensity * 120,
        steps: 16,
      });
    } else {
      const supplied = typeof ctx.getBeatTimesSec === 'function' ? ctx.getBeatTimesSec() : [];
      let beatTimesSec = Array.isArray(supplied) ? supplied : [];
      if (beatTimesSec.length === 0) {
        const count = Math.max(3, Math.round(durationSec * (0.8 + intensity * 1.6)));
        beatTimesSec = Array.from({ length: count }, (_, idx) => startSec + (durationSec * idx) / count);
      }
      const spread = 8 + intensity * 26;
      keys = generateBeatCuts({
        center,
        basePose: pose,
        beatTimesSec,
        fovRange: [clamp(fov - spread, 18, 90), clamp(fov + spread, 24, 110)],
        seed: runSeed,
      });
    }

    ctx.applyKeys?.(keys);
    return keys;
  };

  genBtn.addEventListener('click', () => { generate(); });

  return {
    element: root,
    generate,
    setMove(move) {
      if (CHOREO_MOVES.includes(move)) moveSelect.value = move;
    },
    getState() {
      return {
        move: moveSelect.value,
        durationSec: Number(durInput.value),
        intensity: Number(intInput.value),
      };
    },
    destroy() {
      root.remove();
    },
  };
}
