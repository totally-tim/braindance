// Velocity-driven kinetic particle shedding. Samples frame-to-frame depth velocity from the
// 512x424 depth stream, spawns luminous particles on high-speed motion, advects them through a
// divergence-free 3D curl field plus gravity, and bounces them off the levelled floor plane.

import * as THREE from 'three';
import { DEPTH_H, DEPTH_W, POINTS } from './format.js';
import { CLIP_FAR_DEFAULT, CLIP_NEAR_DEFAULT, unprojectPixel } from './crop-box.js';

export const KINETIC_DEFAULTS = Object.freeze({
  enabled: false,
  threshold: 450,
  curl: 0.8,
  gravity: 1.6,
  lifeSec: 1.4,
  floorY: -1.0,
  size: 4,
  snapDelta: 250,
  restitution: 0.45,
  maxSpawnPerStep: 320,
  sampleStride: 4,
  nearClip: CLIP_NEAR_DEFAULT,
  farClip: CLIP_FAR_DEFAULT,
});

const CURL_FREQ = 2.1;
const CURL_DRIFT = 0.9;

/**
 * Divergence-free analytic 3D curl of a sinusoidal vector potential.
 * Written into `out` (with `.x`, `.y`, `.z`) and returned so inner loops allocate nothing.
 */
export function curlField(x, y, z, time, out) {
  const target = out ?? { x: 0, y: 0, z: 0 };
  const phi = time * CURL_DRIFT;
  const fx = x * CURL_FREQ;
  const fy = y * CURL_FREQ;
  const fz = z * CURL_FREQ;
  const sfx = Math.sin(fx + phi);
  const cfx = Math.cos(fx + phi);
  const sfy = Math.sin(fy + phi);
  const cfy = Math.cos(fy + phi);
  const sfz = Math.sin(fz + phi);
  const cfz = Math.cos(fz + phi);

  const sinX = Math.sin(fx);
  const cosX = Math.cos(fx);
  const sinY = Math.sin(fy);
  const cosY = Math.cos(fy);
  const sinZ = Math.sin(fz);
  const cosZ = Math.cos(fz);

  target.x = -sfx * sinY - cfz * cosX;
  target.y = -sfy * sinZ - cfx * cosY;
  target.z = -sfz * sinX - cfy * cosZ;
  return target;
}

function applyQuaternion(v, q) {
  const qx = Array.isArray(q) ? q[0] : q.x;
  const qy = Array.isArray(q) ? q[1] : q.y;
  const qz = Array.isArray(q) ? q[2] : q.z;
  const qw = Array.isArray(q) ? q[3] : q.w;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;
  v.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  v.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
  v.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
}

function speedColor(speedMmPerSec, threshold, out, offset) {
  const heat = Math.max(0, Math.min(1, (speedMmPerSec - threshold) / Math.max(250, threshold * 2.5)));
  if (heat < 0.5) {
    const f = heat * 2;
    out[offset] = 0.22 + (0.98 - 0.22) * f;
    out[offset + 1] = 0.88 + (0.72 - 0.88) * f;
    out[offset + 2] = 1.0 + (0.28 - 1.0) * f;
  } else {
    const f = (heat - 0.5) * 2;
    out[offset] = 0.98 + (1.0 - 0.98) * f;
    out[offset + 1] = 0.72 + (0.97 - 0.72) * f;
    out[offset + 2] = 0.28 + (0.92 - 0.28) * f;
  }
}

/**
 * Creates a Three.js `Points` kinetic particle simulation attached to `scene`.
 */
export function createKineticParticles(scene, config = {}) {
  const capacity = Math.max(64, Math.floor(config.maxParticles ?? 12000));
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  const baseColors = new Float32Array(capacity * 3);
  const vel = new Float32Array(capacity * 3);
  const age = new Float32Array(capacity);
  const life = new Float32Array(capacity);

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colAttr);
  geometry.setDrawRange(0, 0);

  const material = new THREE.PointsMaterial({
    size: KINETIC_DEFAULTS.size,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.visible = false;
  if (scene) scene.add(points);

  let alive = 0;
  let simTime = 0;
  let phase = 0;
  let rngState = 0x6d2b79f5;

  function nextRand() {
    let x = rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngState = x;
    return (x >>> 0) / 4294967296;
  }

  function removeAt(i) {
    const last = alive - 1;
    if (i !== last) {
      const i3 = i * 3;
      const l3 = last * 3;
      positions[i3] = positions[l3];
      positions[i3 + 1] = positions[l3 + 1];
      positions[i3 + 2] = positions[l3 + 2];
      colors[i3] = colors[l3];
      colors[i3 + 1] = colors[l3 + 1];
      colors[i3 + 2] = colors[l3 + 2];
      baseColors[i3] = baseColors[l3];
      baseColors[i3 + 1] = baseColors[l3 + 1];
      baseColors[i3 + 2] = baseColors[l3 + 2];
      vel[i3] = vel[l3];
      vel[i3 + 1] = vel[l3 + 1];
      vel[i3 + 2] = vel[l3 + 2];
      age[i] = age[last];
      life[i] = life[last];
    }
    alive = last;
  }

  const curlScratch = { x: 0, y: 0, z: 0 };
  const ptScratch = { x: 0, y: 0, z: 0 };
  const velScratch = { x: 0, y: 0, z: 0 };

  function step(dtSec, depthPrev, depthCurr, intrinsics, opts = {}) {
    if (!opts?.enabled) {
      points.visible = false;
      return alive;
    }
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      points.visible = alive > 0;
      geometry.setDrawRange(0, alive);
      return alive;
    }

    const dt = Math.min(dtSec, 0.1);
    simTime += dt;

    const curlStrength = Number.isFinite(opts.curl) ? opts.curl : KINETIC_DEFAULTS.curl;
    const gravity = Number.isFinite(opts.gravity) ? opts.gravity : KINETIC_DEFAULTS.gravity;
    const lifeSec = Math.max(0.05, Number.isFinite(opts.lifeSec) ? opts.lifeSec : KINETIC_DEFAULTS.lifeSec);
    const floorY = Number.isFinite(opts.floorY) ? opts.floorY : KINETIC_DEFAULTS.floorY;
    const restitution = Math.max(0, Math.min(0.95, Number.isFinite(opts.restitution) ? opts.restitution : KINETIC_DEFAULTS.restitution));
    const threshold = Math.max(1, Number.isFinite(opts.threshold) ? opts.threshold : KINETIC_DEFAULTS.threshold);
    const snapDelta = Math.max(1, Number.isFinite(opts.snapDelta) ? opts.snapDelta : KINETIC_DEFAULTS.snapDelta);
    const size = Math.max(0.5, Number.isFinite(opts.size) ? opts.size : KINETIC_DEFAULTS.size);
    const maxSpawn = Math.max(0, Math.floor(opts.maxSpawnPerStep ?? KINETIC_DEFAULTS.maxSpawnPerStep));
    const stride = Math.max(1, Math.min(32, Math.round(opts.sampleStride ?? KINETIC_DEFAULTS.sampleStride)));
    const nearMm = Math.max(1, (Number.isFinite(opts.nearClip) ? opts.nearClip : KINETIC_DEFAULTS.nearClip) * 1000);
    const farMm = Math.max(nearMm + 1, (Number.isFinite(opts.farClip) ? opts.farClip : KINETIC_DEFAULTS.farClip) * 1000);
    const levelQuat = opts.levelQuat ?? null;
    const damp = Math.exp(-0.85 * dt);

    // 1. Advect existing particles, apply 3D curl + gravity, and bounce off the floor plane.
    for (let i = 0; i < alive; ) {
      const nextAge = age[i] + dt;
      if (nextAge >= life[i]) {
        removeAt(i);
        continue;
      }
      age[i] = nextAge;
      const i3 = i * 3;
      let px = positions[i3];
      let py = positions[i3 + 1];
      let pz = positions[i3 + 2];
      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];

      if (curlStrength !== 0) {
        curlField(px, py, pz, simTime, curlScratch);
        vx += curlScratch.x * curlStrength * dt;
        vy += curlScratch.y * curlStrength * dt;
        vz += curlScratch.z * curlStrength * dt;
      }
      vy -= gravity * dt;

      vx *= damp;
      vy *= damp;
      vz *= damp;

      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;

      if (py < floorY) {
        py = floorY + (floorY - py) * restitution;
        if (py < floorY) py = floorY;
        if (vy < 0) vy = -vy * restitution;
        vx *= 0.82;
        vz *= 0.82;
      }

      positions[i3] = px;
      positions[i3 + 1] = py;
      positions[i3 + 2] = pz;
      vel[i3] = vx;
      vel[i3 + 1] = vy;
      vel[i3 + 2] = vz;

      const remain = 1 - nextAge / life[i];
      const fade = remain * remain;
      colors[i3] = baseColors[i3] * fade;
      colors[i3 + 1] = baseColors[i3 + 1] * fade;
      colors[i3 + 2] = baseColors[i3 + 2] * fade;
      i++;
    }

    // 2. Spawn new particles from frame-to-frame depth velocity.
    if (maxSpawn > 0 && alive < capacity
        && depthPrev && depthCurr && depthPrev.length >= POINTS && depthCurr.length >= POINTS
        && intrinsics && intrinsics.fx > 0 && intrinsics.fy > 0) {
      const spanSec = opts.spanSec > 0 ? opts.spanSec : Math.max(dt, 1 / 30);
      const offRow = phase % stride;
      const offCol = Math.floor(phase / stride) % stride;
      phase = (phase + 1) % (stride * stride);

      let spawned = 0;
      for (let row = offRow; row < DEPTH_H && spawned < maxSpawn && alive < capacity; row += stride) {
        const rowOff = row * DEPTH_W;
        for (let col = offCol; col < DEPTH_W && spawned < maxSpawn && alive < capacity; col += stride) {
          const idx = rowOff + col;
          const mmP = depthPrev[idx];
          const mmC = depthCurr[idx];
          if (mmP === 0 || mmC === 0 || mmC < nearMm || mmC > farMm) continue;
          const delta = mmC - mmP;
          const absDelta = Math.abs(delta);
          if (absDelta >= snapDelta) continue;
          const speedMmPerSec = absDelta / spanSec;
          if (speedMmPerSec < threshold) continue;

          unprojectPixel(col, row, mmC * 0.001, intrinsics, ptScratch);
          const radialSpeed = Math.max(-2.5, Math.min(2.5, (-delta * 0.001) / spanSec));
          const rx = (nextRand() - 0.5) * 0.65;
          const ry = (nextRand() - 0.25) * 0.65;
          const rz = radialSpeed * 0.45 + (nextRand() - 0.5) * 0.35;
          velScratch.x = rx;
          velScratch.y = ry;
          velScratch.z = rz;

          if (levelQuat) {
            applyQuaternion(ptScratch, levelQuat);
            applyQuaternion(velScratch, levelQuat);
          }

          const pIdx = alive;
          const p3 = pIdx * 3;
          positions[p3] = ptScratch.x;
          positions[p3 + 1] = Math.max(floorY, ptScratch.y);
          positions[p3 + 2] = ptScratch.z;
          vel[p3] = velScratch.x;
          vel[p3 + 1] = velScratch.y;
          vel[p3 + 2] = velScratch.z;
          age[pIdx] = 0;
          life[pIdx] = lifeSec * (0.7 + nextRand() * 0.6);

          speedColor(speedMmPerSec, threshold, baseColors, p3);
          colors[p3] = baseColors[p3];
          colors[p3 + 1] = baseColors[p3 + 1];
          colors[p3 + 2] = baseColors[p3 + 2];

          alive++;
          spawned++;
        }
      }
    }

    material.size = size;
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    geometry.setDrawRange(0, alive);
    points.visible = alive > 0;
    return alive;
  }

  function clear() {
    alive = 0;
    simTime = 0;
    phase = 0;
    rngState = 0x6d2b79f5;
    geometry.setDrawRange(0, 0);
    points.visible = false;
  }

  function getCount() {
    return alive;
  }

  function getPositions() {
    return positions.subarray(0, alive * 3);
  }

  function dispose() {
    points.removeFromParent();
    geometry.dispose();
    material.dispose();
  }

  return { step, clear, dispose, getCount, getPositions, points };
}
