// Playable camera instruments: gamepad flight, recorded camera-pass simplification,
// and remote gyro/6DoF pose reception.

import * as THREE from 'three';
import { FLY_STALL_S, LOOK_POLE_EPS } from './fly.js';
import { EASE_IN_LINEAR, EASE_OUT_LINEAR, copyHandle } from './curve.js';

export const GAMEPAD_DEADZONE = 0.12;
export const GAMEPAD_SPEED_TIERS = Object.freeze([0.35, 1, 2.5]);
export const CAMERA_FOV_MIN = 12;
export const CAMERA_FOV_MAX = 110;
export const PASS_DEFAULTS = Object.freeze({
  minIntervalSec: 1 / 60,
  posTolerance: 0.02,
  rotToleranceDeg: 1.0,
  fovToleranceDeg: 0.5,
});

const WORLD_Z_AXIS = new THREE.Vector3(0, 0, 1);
const WORLD_X_AXIS = new THREE.Vector3(1, 0, 0);
const WORLD_Y_AXIS = new THREE.Vector3(0, 1, 0);
const SCREEN_Q = new THREE.Quaternion();
const CAMERA_ALIGN_Q = new THREE.Quaternion().setFromAxisAngle(WORLD_X_AXIS, -Math.PI / 2);
const EULER_SCRATCH = new THREE.Euler();

const scratchForward = new THREE.Vector3();
const scratchRight = new THREE.Vector3();
const scratchUp = new THREE.Vector3();
const scratchMove = new THREE.Vector3();
const scratchOffset = new THREE.Vector3();
const scratchPos = new THREE.Vector3();
const scratchQuat = new THREE.Quaternion();
const scratchSlerpA = new THREE.Quaternion();
const scratchSlerpB = new THREE.Quaternion();

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Rescales a stick axis outside the deadzone continuously onto [-1, 1]. */
export function applyDeadzone(value, deadzone = GAMEPAD_DEADZONE) {
  if (!Number.isFinite(value)) return 0;
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : GAMEPAD_DEADZONE, 0, 0.95);
  const clamped = clamp(value, -1, 1);
  const mag = Math.abs(clamped);
  if (mag <= dz) return 0;
  return Math.sign(clamped) * ((mag - dz) / (1 - dz));
}

const buttonValue = (pad, index) => {
  const b = pad?.buttons?.[index];
  if (!b) return 0;
  if (typeof b === 'number') return clamp(b, 0, 1);
  if (Number.isFinite(b.value)) return clamp(b.value, 0, 1);
  return b.pressed ? 1 : 0;
};

const buttonPressed = (pad, index) => {
  const b = pad?.buttons?.[index];
  if (!b) return false;
  if (typeof b === 'number') return b > 0.5;
  return Boolean(b.pressed || (Number.isFinite(b.value) && b.value > 0.5));
};

/** Reads a standard-layout Gamepad into normalized flight, look, climb, zoom and buttons. */
export function readGamepadInput(pad, { deadzone = GAMEPAD_DEADZONE, triggerMode = 'climb' } = {}) {
  if (!pad || !Array.isArray(pad.axes)) {
    return {
      strafe: 0,
      forward: 0,
      yaw: 0,
      pitch: 0,
      climb: 0,
      zoom: 0,
      lb: false,
      rb: false,
      mark: false,
      record: false,
    };
  }
  const strafe = applyDeadzone(pad.axes[0] ?? 0, deadzone);
  // Up on left stick is negative Y in the W3C standard gamepad layout.
  const forward = -applyDeadzone(pad.axes[1] ?? 0, deadzone);
  const yaw = applyDeadzone(pad.axes[2] ?? 0, deadzone);
  const pitch = applyDeadzone(pad.axes[3] ?? 0, deadzone);
  const lt = applyDeadzone(buttonValue(pad, 6), 0.05);
  const rt = applyDeadzone(buttonValue(pad, 7), 0.05);
  const dpadUp = buttonPressed(pad, 12) ? 1 : 0;
  const dpadDown = buttonPressed(pad, 13) ? 1 : 0;
  const triggerAxis = rt - lt;
  const climb = triggerMode === 'zoom' ? 0 : triggerAxis;
  const zoom = (triggerMode === 'zoom' ? triggerAxis : 0) + (dpadUp - dpadDown);
  return {
    strafe,
    forward,
    yaw,
    pitch,
    climb,
    zoom: clamp(zoom, -1, 1),
    lb: buttonPressed(pad, 4),
    rb: buttonPressed(pad, 5),
    mark: buttonPressed(pad, 2),
    record: buttonPressed(pad, 3),
  };
}

/**
 * Live Gamepad API flight controller with deadzone, exponential smoothing,
 * speed tiers, climb/zoom triggers and rising-edge transport actions.
 */
export function createGamepadController({
  getGamepads = () => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []),
  deadzone = GAMEPAD_DEADZONE,
  smoothingSec = 0.08,
  flySpeed = 2.0,
  climbSpeed = 1.6,
  lookSpeedDeg = 110,
  zoomSpeedDeg = 40,
  minFov = CAMERA_FOV_MIN,
  maxFov = CAMERA_FOV_MAX,
  triggerMode: initialTriggerMode = 'climb',
} = {}) {
  let speedIndex = 1;
  let triggerMode = initialTriggerMode === 'zoom' ? 'zoom' : 'climb';
  let smoothStrafe = 0;
  let smoothForward = 0;
  let smoothYaw = 0;
  let smoothPitch = 0;
  let smoothClimb = 0;
  let smoothZoom = 0;
  let prevLb = false;
  let prevRb = false;
  let prevMark = false;
  let prevRecord = false;
  let lastPad = null;

  const pickGamepad = () => {
    const list = getGamepads();
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p && p.connected !== false) return p;
    }
    return null;
  };

  function reset() {
    smoothStrafe = 0;
    smoothForward = 0;
    smoothYaw = 0;
    smoothPitch = 0;
    smoothClimb = 0;
    smoothZoom = 0;
    prevLb = false;
    prevRb = false;
    prevMark = false;
    prevRecord = false;
  }

  function setTriggerMode(mode) {
    triggerMode = mode === 'zoom' ? 'zoom' : 'climb';
  }

  function status() {
    const pad = pickGamepad();
    lastPad = pad;
    return {
      connected: Boolean(pad),
      id: pad ? String(pad.id ?? 'Gamepad') : '',
      index: pad && Number.isInteger(pad.index) ? pad.index : -1,
      speedMultiplier: GAMEPAD_SPEED_TIERS[speedIndex],
      triggerMode,
    };
  }

  function step(camera, target, up, dtSec) {
    const pad = pickGamepad();
    lastPad = pad;
    const actions = { togglePlay: false, cycleSpeed: false, mark: false, toggleRecord: false };
    if (!pad) {
      reset();
      return { active: false, moved: false, actions, speedMultiplier: GAMEPAD_SPEED_TIERS[speedIndex] };
    }

    const raw = readGamepadInput(pad, { deadzone, triggerMode });
    if (raw.lb && !prevLb) {
      speedIndex = (speedIndex + 1) % GAMEPAD_SPEED_TIERS.length;
      actions.cycleSpeed = true;
    }
    if (raw.rb && !prevRb) actions.togglePlay = true;
    if (raw.mark && !prevMark) actions.mark = true;
    if (raw.record && !prevRecord) actions.toggleRecord = true;
    prevLb = raw.lb;
    prevRb = raw.rb;
    prevMark = raw.mark;
    prevRecord = raw.record;

    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 0, 0, FLY_STALL_S);
    const alpha = smoothingSec <= 0 ? 1 : 1 - Math.exp(-dt / smoothingSec);
    smoothStrafe += (raw.strafe - smoothStrafe) * alpha;
    smoothForward += (raw.forward - smoothForward) * alpha;
    smoothYaw += (raw.yaw - smoothYaw) * alpha;
    smoothPitch += (raw.pitch - smoothPitch) * alpha;
    smoothClimb += (raw.climb - smoothClimb) * alpha;
    smoothZoom += (raw.zoom - smoothZoom) * alpha;

    // Snap tiny exponential tails back to zero so an idle stick stops requesting redraws.
    if (Math.abs(smoothStrafe) < 1e-4 && raw.strafe === 0) smoothStrafe = 0;
    if (Math.abs(smoothForward) < 1e-4 && raw.forward === 0) smoothForward = 0;
    if (Math.abs(smoothYaw) < 1e-4 && raw.yaw === 0) smoothYaw = 0;
    if (Math.abs(smoothPitch) < 1e-4 && raw.pitch === 0) smoothPitch = 0;
    if (Math.abs(smoothClimb) < 1e-4 && raw.climb === 0) smoothClimb = 0;
    if (Math.abs(smoothZoom) < 1e-4 && raw.zoom === 0) smoothZoom = 0;

    const speed = GAMEPAD_SPEED_TIERS[speedIndex];
    let moved = false;

    if (camera && dt > 0) {
      scratchUp.copy(up ?? WORLD_Y_AXIS).normalize();
      if (target) {
        scratchOffset.subVectors(target, camera.position);
      } else {
        scratchOffset.set(0, 0, -1).applyQuaternion(camera.quaternion);
      }
      const orbitDist = Math.max(0.1, scratchOffset.length());
      if (scratchOffset.lengthSq() < 1e-12) {
        scratchOffset.set(0, 0, -orbitDist).applyQuaternion(camera.quaternion);
      }

      if (smoothYaw !== 0 || smoothPitch !== 0) {
        const yawRad = THREE.MathUtils.degToRad(-smoothYaw * lookSpeedDeg * dt);
        scratchOffset.applyAxisAngle(scratchUp, yawRad);
        scratchRight.crossVectors(scratchOffset, scratchUp);
        if (scratchRight.lengthSq() >= 1e-12) {
          scratchRight.normalize();
          const polar = Math.acos(clamp(scratchOffset.dot(scratchUp) / scratchOffset.length(), -1, 1));
          const pitchRad = THREE.MathUtils.degToRad(smoothPitch * lookSpeedDeg * dt);
          const wanted = clamp(polar + pitchRad, LOOK_POLE_EPS, Math.PI - LOOK_POLE_EPS);
          scratchOffset.applyAxisAngle(scratchRight, polar - wanted);
        }
        moved = true;
      }

      if (smoothStrafe !== 0 || smoothForward !== 0 || smoothClimb !== 0) {
        scratchForward.copy(scratchOffset).normalize();
        scratchRight.crossVectors(scratchForward, scratchUp);
        if (scratchRight.lengthSq() < 1e-12) scratchRight.copy(WORLD_X_AXIS);
        else scratchRight.normalize();

        scratchMove.set(0, 0, 0);
        scratchMove.addScaledVector(scratchForward, smoothForward * flySpeed * speed * dt);
        scratchMove.addScaledVector(scratchRight, smoothStrafe * flySpeed * speed * dt);
        scratchMove.addScaledVector(scratchUp, smoothClimb * climbSpeed * speed * dt);
        camera.position.add(scratchMove);
        moved = true;
      }

      if (moved) {
        if (target) {
          target.copy(camera.position).add(scratchOffset);
          camera.up.copy(scratchUp);
          camera.lookAt(target);
        } else {
          scratchPos.copy(camera.position).add(scratchOffset);
          camera.up.copy(scratchUp);
          camera.lookAt(scratchPos);
        }
      }

      if (smoothZoom !== 0) {
        const nextFov = clamp(camera.fov - smoothZoom * zoomSpeedDeg * dt, minFov, maxFov);
        if (Math.abs(nextFov - camera.fov) > 1e-6) {
          camera.fov = nextFov;
          if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
          moved = true;
        }
      }
    }

    return {
      active: Boolean(lastPad),
      moved,
      actions,
      speedMultiplier: speed,
    };
  }

  return { status, step, reset, setTriggerMode };
}

function normalizeSample(sample) {
  if (!sample || typeof sample !== 'object' || !Number.isFinite(sample.t)) return null;
  const src = sample.value && typeof sample.value === 'object' ? sample.value : sample;
  if (!Array.isArray(src.position) || src.position.length !== 3) return null;
  if (!Array.isArray(src.quaternion) || src.quaternion.length !== 4) return null;
  const pos = src.position.map(Number);
  const quat = src.quaternion.map(Number);
  if (!pos.every(Number.isFinite) || !quat.every(Number.isFinite)) return null;
  const qLen = Math.hypot(quat[0], quat[1], quat[2], quat[3]);
  if (qLen < 1e-9) return null;
  const qNorm = [quat[0] / qLen, quat[1] / qLen, quat[2] / qLen, quat[3] / qLen];
  const fov = src.fov === undefined ? undefined : Number(src.fov);
  if (fov !== undefined && !Number.isFinite(fov)) return null;
  return {
    t: sample.t,
    value: {
      position: pos,
      quaternion: qNorm,
      ...(fov === undefined ? {} : { fov }),
    },
  };
}

function makeCameraKey(sample) {
  return {
    t: sample.t,
    value: {
      position: [...sample.value.position],
      quaternion: [...sample.value.quaternion],
      ...(sample.value.fov === undefined ? {} : { fov: sample.value.fov }),
    },
    easeOut: copyHandle(EASE_OUT_LINEAR),
    easeIn: copyHandle(EASE_IN_LINEAR),
  };
}

/** Geodesic angle in degrees between two unit quaternions [x, y, z, w]. */
export function quaternionAngleDeg(a, b) {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return (2 * Math.acos(clamp(dot, 0, 1)) * 180) / Math.PI;
}

/**
 * Simplifies sampled camera poses into clean spline keyframes using time-parameterized
 * 3D Ramer-Douglas-Peucker with quaternion geodesic angle and FOV tolerances.
 */
export function simplifyCameraPass(samples, {
  posTolerance = PASS_DEFAULTS.posTolerance,
  rotToleranceDeg = PASS_DEFAULTS.rotToleranceDeg,
  fovToleranceDeg = PASS_DEFAULTS.fovToleranceDeg,
} = {}) {
  if (!Array.isArray(samples) || samples.length === 0) return [];
  const clean = [];
  for (const s of samples) {
    const norm = normalizeSample(s);
    if (!norm) continue;
    if (clean.length > 0 && norm.t <= clean[clean.length - 1].t) {
      if (norm.t === clean[clean.length - 1].t) clean[clean.length - 1] = norm;
      continue;
    }
    clean.push(norm);
  }
  if (clean.length === 0) return [];
  if (clean.length === 1) return [makeCameraKey(clean[0])];

  const posTol = Math.max(1e-6, Number.isFinite(posTolerance) ? posTolerance : PASS_DEFAULTS.posTolerance);
  const rotTol = Math.max(1e-4, Number.isFinite(rotToleranceDeg) ? rotToleranceDeg : PASS_DEFAULTS.rotToleranceDeg);
  const fovTol = Math.max(1e-4, Number.isFinite(fovToleranceDeg) ? fovToleranceDeg : PASS_DEFAULTS.fovToleranceDeg);

  const keep = new Uint8Array(clean.length);
  keep[0] = 1;
  keep[clean.length - 1] = 1;

  const stack = [[0, clean.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    if (end - start <= 1) continue;
    const a = clean[start];
    const b = clean[end];
    const span = b.t - a.t;
    scratchSlerpA.fromArray(a.value.quaternion);
    scratchSlerpB.fromArray(b.value.quaternion);

    let worstScore = 0;
    let worstIndex = -1;

    for (let i = start + 1; i < end; i++) {
      const p = clean[i];
      const u = span > 0 ? clamp((p.t - a.t) / span, 0, 1) : 0;

      const ix = a.value.position[0] + (b.value.position[0] - a.value.position[0]) * u;
      const iy = a.value.position[1] + (b.value.position[1] - a.value.position[1]) * u;
      const iz = a.value.position[2] + (b.value.position[2] - a.value.position[2]) * u;
      const posErr = Math.hypot(
        p.value.position[0] - ix,
        p.value.position[1] - iy,
        p.value.position[2] - iz,
      );

      scratchQuat.copy(scratchSlerpA).slerp(scratchSlerpB, u);
      const rotErr = quaternionAngleDeg(p.value.quaternion, [
        scratchQuat.x, scratchQuat.y, scratchQuat.z, scratchQuat.w,
      ]);

      let fovErr = 0;
      if (a.value.fov !== undefined && b.value.fov !== undefined && p.value.fov !== undefined) {
        const interpFov = a.value.fov + (b.value.fov - a.value.fov) * u;
        fovErr = Math.abs(p.value.fov - interpFov);
      }

      const score = Math.max(posErr / posTol, rotErr / rotTol, fovErr / fovTol);
      if (score > worstScore) {
        worstScore = score;
        worstIndex = i;
      }
    }

    if (worstScore > 1 && worstIndex > start && worstIndex < end) {
      keep[worstIndex] = 1;
      stack.push([start, worstIndex], [worstIndex, end]);
    }
  }

  const keys = [];
  for (let i = 0; i < clean.length; i++) {
    if (!keep[i]) continue;
    const key = makeCameraKey(clean[i]);
    // Keep consecutive quaternions in the same hemisphere so slerp takes the short arc.
    if (keys.length > 0) {
      const prev = keys[keys.length - 1].value.quaternion;
      const cur = key.value.quaternion;
      const dot = prev[0] * cur[0] + prev[1] * cur[1] + prev[2] * cur[2] + prev[3] * cur[3];
      if (dot < 0) {
        cur[0] = -cur[0];
        cur[1] = -cur[1];
        cur[2] = -cur[2];
        cur[3] = -cur[3];
      }
    }
    keys.push(key);
  }
  return keys;
}

/** Captures live camera poses during playback and simplifies them on stop. */
export function createCameraPassRecorder({
  minIntervalSec = PASS_DEFAULTS.minIntervalSec,
  posTolerance = PASS_DEFAULTS.posTolerance,
  rotToleranceDeg = PASS_DEFAULTS.rotToleranceDeg,
  fovToleranceDeg = PASS_DEFAULTS.fovToleranceDeg,
} = {}) {
  let recording = false;
  let samples = [];

  function start() {
    recording = true;
    samples = [];
  }

  function sample(t, poseOrCamera) {
    if (!recording || !Number.isFinite(t) || !poseOrCamera) return false;
    const last = samples[samples.length - 1];
    if (last && t < last.t) return false;
    if (last && t - last.t < minIntervalSec - 1e-9) return false;

    let pose;
    if (poseOrCamera.isCamera || (poseOrCamera.position?.toArray && poseOrCamera.quaternion?.toArray)) {
      pose = {
        position: poseOrCamera.position.toArray(),
        quaternion: poseOrCamera.quaternion.toArray(),
        ...(Number.isFinite(poseOrCamera.fov) ? { fov: poseOrCamera.fov } : {}),
      };
    } else {
      pose = poseOrCamera;
    }

    const norm = normalizeSample({ t, value: pose });
    if (!norm) return false;
    samples.push(norm);
    return true;
  }

  function stop(overrides = {}) {
    recording = false;
    const result = simplifyCameraPass(samples, {
      posTolerance: overrides.posTolerance ?? posTolerance,
      rotToleranceDeg: overrides.rotToleranceDeg ?? rotToleranceDeg,
      fovToleranceDeg: overrides.fovToleranceDeg ?? fovToleranceDeg,
    });
    return result;
  }

  function clear() {
    recording = false;
    samples = [];
  }

  return {
    start,
    sample,
    stop,
    clear,
    isRecording: () => recording,
    sampleCount: () => samples.length,
  };
}

/**
 * Converts W3C DeviceOrientation angles (degrees) into a Three.js camera quaternion.
 * Matches the Z-X'-Y'' intrinsic frame rotated from device-flat to camera-forward.
 */
export function orientationToQuaternion(alphaDeg, betaDeg, gammaDeg, screenAngleDeg = 0, out = new THREE.Quaternion()) {
  const alpha = THREE.MathUtils.degToRad(Number.isFinite(alphaDeg) ? alphaDeg : 0);
  const beta = THREE.MathUtils.degToRad(Number.isFinite(betaDeg) ? betaDeg : 0);
  const gamma = THREE.MathUtils.degToRad(Number.isFinite(gammaDeg) ? gammaDeg : 0);
  const screen = THREE.MathUtils.degToRad(Number.isFinite(screenAngleDeg) ? screenAngleDeg : 0);
  EULER_SCRATCH.set(beta, alpha, -gamma, 'YXZ');
  out.setFromEuler(EULER_SCRATCH);
  out.multiply(CAMERA_ALIGN_Q);
  SCREEN_Q.setFromAxisAngle(WORLD_Z_AXIS, -screen);
  out.multiply(SCREEN_Q);
  return out.normalize();
}

/**
 * Receives remote gyro/6DoF poses from `/perform/pose` (SSE, HTTP polling, or direct
 * `ingest` from WebSocket) and applies them smoothly to the viewport camera.
 */
export function createRemotePoseReceiver({
  url = '/perform/pose',
  eventsUrl = '/perform/pose/events',
  pollMs = 50,
  smoothingSec = 0.06,
  minFov = CAMERA_FOV_MIN,
  maxFov = CAMERA_FOV_MAX,
  onCommand = null,
  onStatus = null,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  EventSourceImpl = typeof EventSource === 'function' ? EventSource : null,
} = {}) {
  let running = false;
  let connected = false;
  let latestPose = null;
  let lastCommandSeq = 0;
  let eventSource = null;
  let pollTimer = null;
  let anchorPos = null;
  let anchorQuat = null;
  let hasSmooth = false;
  const smoothPos = new THREE.Vector3();
  const smoothQuat = new THREE.Quaternion();
  let smoothFov = 50;

  const notifyStatus = () => {
    if (typeof onStatus === 'function') onStatus(status());
  };

  function ingest(envelope) {
    const pose = envelope && typeof envelope === 'object' && envelope.pose ? envelope.pose : envelope;
    if (!pose || typeof pose !== 'object') return false;
    latestPose = pose;
    if (!connected) {
      connected = true;
      notifyStatus();
    }
    if (Number.isInteger(pose.commandSeq) && pose.commandSeq > lastCommandSeq && pose.command) {
      lastCommandSeq = pose.commandSeq;
      if (typeof onCommand === 'function') onCommand(pose.command, pose);
    }
    return true;
  }

  function startPolling() {
    if (pollTimer !== null || !fetchImpl) return;
    const tick = async () => {
      if (!running) return;
      try {
        const res = await fetchImpl(url, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data && data.pose) ingest(data.pose);
        }
      } catch {
        if (connected) {
          connected = false;
          notifyStatus();
        }
      }
      if (running) pollTimer = setTimeout(tick, pollMs);
    };
    tick();
  }

  function start() {
    if (running) return;
    running = true;
    anchorPos = null;
    anchorQuat = null;
    hasSmooth = false;
    if (EventSourceImpl && eventsUrl) {
      try {
        eventSource = new EventSourceImpl(eventsUrl);
        eventSource.onopen = () => {
          connected = true;
          notifyStatus();
        };
        eventSource.onmessage = (ev) => {
          try {
            const data = JSON.parse(ev.data);
            ingest(data);
          } catch {
            // Ignore malformed relay frames.
          }
        };
        eventSource.onerror = () => {
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          connected = false;
          notifyStatus();
          if (running) startPolling();
        };
        return;
      } catch {
        eventSource = null;
      }
    }
    startPolling();
  }

  function stop() {
    running = false;
    connected = false;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    notifyStatus();
  }

  function setAnchor(camera) {
    if (!camera) return;
    anchorPos = camera.position.clone();
    anchorQuat = camera.quaternion.clone();
    hasSmooth = false;
  }

  function apply(camera, target, dtSec) {
    if (!camera || !latestPose) return false;
    if (!anchorPos) {
      anchorPos = camera.position.clone();
      anchorQuat = camera.quaternion.clone();
    }

    if (Array.isArray(latestPose.quaternion) && latestPose.quaternion.length === 4) {
      scratchQuat.fromArray(latestPose.quaternion).normalize();
    } else if (latestPose.euler) {
      orientationToQuaternion(
        latestPose.euler.alpha,
        latestPose.euler.beta,
        latestPose.euler.gamma,
        latestPose.euler.screen ?? 0,
        scratchQuat,
      );
    } else {
      scratchQuat.copy(anchorQuat);
    }

    if (Array.isArray(latestPose.position) && latestPose.position.length === 3) {
      scratchPos.fromArray(latestPose.position);
    } else {
      scratchPos.copy(anchorPos);
      const dolly = Number.isFinite(latestPose.dolly) ? latestPose.dolly : 0;
      const vertical = Number.isFinite(latestPose.vertical) ? latestPose.vertical : 0;
      scratchForward.set(0, 0, -1).applyQuaternion(scratchQuat);
      scratchPos.addScaledVector(scratchForward, dolly);
      scratchPos.y += vertical;
    }

    const wantedFov = Number.isFinite(latestPose.fov)
      ? clamp(latestPose.fov, minFov, maxFov)
      : camera.fov;

    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 0, 0, FLY_STALL_S);
    const alpha = !hasSmooth || smoothingSec <= 0 ? 1 : 1 - Math.exp(-dt / smoothingSec);
    if (!hasSmooth) {
      smoothPos.copy(scratchPos);
      smoothQuat.copy(scratchQuat);
      smoothFov = wantedFov;
      hasSmooth = true;
    } else {
      smoothPos.lerp(scratchPos, alpha);
      smoothQuat.slerp(scratchQuat, alpha);
      smoothFov += (wantedFov - smoothFov) * alpha;
    }

    const posChanged = camera.position.distanceToSquared(smoothPos) > 1e-10;
    const rotChanged = Math.abs(camera.quaternion.dot(smoothQuat)) < 1 - 1e-8;
    const fovChanged = Math.abs(camera.fov - smoothFov) > 1e-4;
    if (!posChanged && !rotChanged && !fovChanged) return false;

    camera.position.copy(smoothPos);
    camera.quaternion.copy(smoothQuat);
    if (fovChanged) {
      camera.fov = smoothFov;
      if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
    }
    if (target) {
      const dist = Math.max(0.25, target.distanceTo(camera.position));
      scratchForward.set(0, 0, -1).applyQuaternion(smoothQuat);
      target.copy(smoothPos).addScaledVector(scratchForward, dist);
    }
    return true;
  }

  function status() {
    return {
      running,
      connected,
      hasPose: latestPose !== null,
      seq: latestPose?.seq ?? 0,
    };
  }

  return {
    start,
    stop,
    ingest,
    setAnchor,
    apply,
    latest: () => latestPose,
    status,
  };
}
