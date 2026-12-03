import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';

import { snapScalar } from '../web/format.js';
import { easeAt, foldRefusal, handleRefusal } from '../web/curve.js';
import {
  DEFAULT_MORPH_CORNERS,
  blendLooks,
  mutateLook,
  describeLookTraits,
  createMorphPad,
  createLookBreeder,
} from '../web/look-morph.js';
import {
  CHOREO_MOVES,
  generateOrbit360,
  generateDollyZoom,
  generateHandheldDrift,
  generatePendulumArc,
  generateBeatCuts,
  createChoreoControls,
} from '../web/camera-choreo.js';

const loadPreset = (name) => JSON.parse(
  readFileSync(new URL(`../presets-builtin/${name}.json`, import.meta.url), 'utf8'),
).values;

/** Representative Braindance registry subset covering look, readings, effects, framing, view, and composition. */
const PARAM_SPECS = {
  pointSize: { def: 9, min: 0.5, max: 64, step: 0.1, kind: 'scalar', tag: 'look', group: 'points' },
  opacity: { def: 1, min: 0.05, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'points' },
  exposure: { def: 1.15, min: 0.05, max: 6, step: 0.05, kind: 'scalar', tag: 'look', group: 'colour' },
  additive: { def: false, kind: 'step', tag: 'look', group: 'points' },
  denoise: { def: true, kind: 'step', tag: 'look', group: 'signal' },
  interpolate: { def: true, kind: 'step', tag: 'look', group: 'signal' },
  readRgb: { def: 1, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'colour', reading: true },
  readDepth: { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'colour', reading: true },
  'ghost.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'ghost', reading: true },
  'ghost.rim': { def: 0.7, min: 0.2, max: 1.5, step: 0.01, kind: 'scalar', tag: 'look', group: 'ghost' },
  'ghost.fill': { def: 0.35, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'ghost' },
  'contour.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'contour', reading: true },
  'contour.bands': { def: 12, min: 1, max: 36, step: 1, kind: 'scalar', tag: 'look', group: 'contour' },
  'contour.width': { def: 0.08, min: 0.01, max: 0.2, step: 0.01, kind: 'scalar', tag: 'look', group: 'contour' },
  'blackwall.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'blackwall', reading: true },
  'blackwall.sweep': { def: 0.28, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'blackwall' },
  'blackwall.scan': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'blackwall' },
  rgbSaturation: { def: 1, min: 0, max: 2, step: 0.01, kind: 'scalar', tag: 'look', group: 'colour' },
  depthGamma: { def: 1, min: 0.25, max: 4, step: 0.05, kind: 'scalar', tag: 'look', group: 'colour' },
  rim: { def: 0.55, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'style' },
  'duotone.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'duotone' },
  'duotone.hue': { def: 0, min: -180, max: 180, step: 1, kind: 'scalar', tag: 'look', group: 'duotone' },
  'duotone.split': { def: 0.5, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'duotone' },
  'duotone.span': { def: 5.95, min: 0.2, max: 9.5, step: 0.05, kind: 'scalar', tag: 'look', group: 'duotone' },
  'lattice.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'displacement' },
  cell: { def: 0.05, min: 0.005, max: 0.5, step: 0.005, kind: 'scalar', tag: 'look', group: 'displacement' },
  'glyph.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glyph' },
  'glyph.tone': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glyph' },
  'glyph.rain': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glyph' },
  'glitch.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glitch' },
  'glitch.density': { def: 0.45, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glitch' },
  'glitch.shove': { def: 0.45, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'glitch' },
  'glitch.tint': { def: 1.8, min: 0, max: 3, step: 0.05, kind: 'scalar', tag: 'look', group: 'glitch' },
  'glitch.bands': { def: 12, min: 1, max: 32, step: 1, kind: 'scalar', tag: 'look', group: 'glitch' },
  'halation.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'halation' },
  'halation.radius': { def: 22, min: 2, max: 60, step: 1, kind: 'scalar', tag: 'look', group: 'halation' },
  'halation.threshold': { def: 0.55, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'halation' },
  'halation.tint': { def: 0.35, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'halation' },
  'datamosh.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'datamosh' },
  'datamosh.reach': { def: 14, min: 0, max: 24, step: 0.5, kind: 'scalar', tag: 'look', group: 'datamosh' },
  'datamosh.decay': { def: 0.88, min: 0, max: 0.98, step: 0.01, kind: 'scalar', tag: 'look', group: 'datamosh' },
  'datamosh.splay': { def: 1, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'datamosh' },
  'rgbsplit.amount': { def: 0, min: 0, max: 3, step: 0.05, kind: 'scalar', tag: 'look', group: 'rgbsplit' },
  'raster.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'raster' },
  'grain.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'grain' },
  'vignette.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'vignette' },
  'streak.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'streak' },
  'rain.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'rain' },
  'thermal.amount': { def: 0, min: 0, max: 1, step: 0.01, kind: 'scalar', tag: 'look', group: 'thermal' },
  'noise.amount': { def: 0, min: 0, max: 0.5, step: 0.005, kind: 'scalar', tag: 'look', group: 'displacement' },
  'ripple.amount': { def: 0, min: 0, max: 0.2, step: 0.005, kind: 'scalar', tag: 'look', group: 'ripple' },
  bloom: { def: 0, min: 0, max: 1, step: 0.05, kind: 'scalar', tag: 'look', group: 'post' },
  trails: { def: 0, min: 0, max: 0.97, step: 0.01, kind: 'scalar', tag: 'look', group: 'motion' },
  crush: { def: 0.018, min: 0, max: 0.2, step: 0.001, kind: 'scalar', tag: 'look', group: 'post' },
  fade: { def: 120, min: 0, max: 1500, step: 10, kind: 'scalar', tag: 'look', group: 'motion' },
  wake: { def: 0, min: 0, max: 4000, step: 10, kind: 'scalar', tag: 'look', group: 'motion' },
  // Framing, view, and composition specs that MUST be excluded from morphing and mutation:
  tilt: { def: 0, min: -90, max: 90, step: 0.5, kind: 'scalar', tag: 'look', group: 'framing' },
  roll: { def: 0, min: -180, max: 180, step: 0.5, kind: 'scalar', tag: 'look', group: 'framing' },
  near: { def: 0.4, min: 0.05, max: 9.5, step: 0.05, kind: 'scalar', tag: 'look', group: 'framing' },
  far: { def: 5, min: 0.05, max: 9.5, step: 0.05, kind: 'scalar', tag: 'look', group: 'framing' },
  crop: { def: true, kind: 'step', tag: 'look', group: 'framing' },
  left: { def: -3, min: -3, max: 3, step: 0.05, kind: 'scalar', tag: 'look', group: 'framing' },
  spin: { def: false, kind: 'step', tag: 'view', group: 'viewer' },
  renderScale: { def: 100, min: 40, max: 200, step: 5, kind: 'scalar', tag: 'view', group: 'viewer' },
  camera: { def: { position: [0, 0.1, 1.6], quaternion: [0, 0, 0, 1], fov: 50 }, kind: 'pose', tag: 'composition' },
  transform: { def: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, kind: 'placement', tag: 'composition' },
};

const EXCLUDED_KEYS = ['tilt', 'roll', 'near', 'far', 'crop', 'left', 'spin', 'renderScale', 'camera', 'transform'];
const READING_KEYS = ['readRgb', 'readDepth', 'ghost.amount', 'contour.amount', 'blackwall.amount'];

const readingSum = (vals) => READING_KEYS.reduce((acc, k) => acc + (vals[k] ?? 0), 0);

function assertSpecsConforming(values) {
  for (const excluded of EXCLUDED_KEYS) {
    assert.equal(Object.hasOwn(values, excluded), false, `${excluded} must be excluded`);
  }
  for (const [name, val] of Object.entries(values)) {
    const spec = PARAM_SPECS[name];
    assert.ok(spec, `unexpected param ${name}`);
    if (spec.kind === 'step' || typeof spec.def === 'boolean') {
      assert.equal(typeof val, 'boolean', `${name} must be boolean`);
    } else {
      assert.equal(typeof val, 'number', `${name} must be number`);
      assert.ok(Number.isFinite(val), `${name} must be finite`);
      assert.ok(val >= spec.min && val <= spec.max, `${name}=${val} out of [${spec.min}, ${spec.max}]`);
      assert.equal(val, snapScalar(spec, val), `${name}=${val} must lie on step grid`);
    }
  }
  const sum = readingSum(values);
  assert.ok(sum > 0 && sum <= 1.05, `reading sum ${sum} must stay coherent in (0, 1.05]`);
}

function assertValidCameraTrack(keys, expectedMinLen = 1) {
  assert.ok(Array.isArray(keys), 'track must be an array');
  assert.ok(keys.length >= expectedMinLen, `expected >= ${expectedMinLen} keys, got ${keys.length}`);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    assert.ok(Number.isFinite(k.t), `key[${i}].t must be finite`);
    if (i > 0) assert.ok(k.t > keys[i - 1].t, `keys must be strictly ascending: ${keys[i - 1].t} -> ${k.t}`);
    assert.equal(k.value.position.length, 3);
    assert.ok(k.value.position.every(Number.isFinite));
    assert.equal(k.value.quaternion.length, 4);
    assert.ok(k.value.quaternion.every(Number.isFinite));
    const qLen = Math.hypot(...k.value.quaternion);
    assert.ok(Math.abs(qLen - 1) < 1e-6, `key[${i}] quaternion length ${qLen} must be unit`);
    assert.ok(Number.isFinite(k.value.fov) && k.value.fov > 0 && k.value.fov < 180);
    assert.equal(handleRefusal(k.easeOut, 0, 1), null, `key[${i}].easeOut invalid`);
    assert.equal(handleRefusal(k.easeIn, 0, 1), null, `key[${i}].easeIn invalid`);
    if (i > 0) {
      assert.equal(foldRefusal(keys[i - 1].easeOut, k.easeIn), null, `segment ${i - 1}->${i} folded`);
    }
  }
}

function assertCameraLooksAt(pose, target, tol = 1e-5) {
  const cam = new THREE.PerspectiveCamera();
  cam.position.fromArray(pose.position);
  cam.lookAt(new THREE.Vector3(...target));
  const q = new THREE.Quaternion().fromArray(pose.quaternion);
  // Two unit quaternions represent the same rotation when |dot(q, cam.quaternion)| === 1.
  const align = Math.abs(q.dot(cam.quaternion));
  assert.ok(Math.abs(1 - align) < tol, `camera orientation disagreed with THREE.lookAt (|dot|=${align})`);
}

// ---------- blendLooks tests ----------

test('blendLooks reproduces exact corner presets and excludes framing/composition', () => {
  const corners = {
    tl: { ...loadPreset('blackwall'), tilt: 25, near: 1.5, spin: true },
    tr: { ...loadPreset('cascade'), roll: -15, far: 3.0 },
    bl: { ...loadPreset('ember'), left: -1.2 },
    br: { ...loadPreset('ghost'), crop: false },
  };
  const coords = [
    ['tl', 0, 0],
    ['tr', 1, 0],
    ['bl', 0, 1],
    ['br', 1, 1],
  ];
  for (const [slot, x, y] of coords) {
    const out = blendLooks(corners, x, y, PARAM_SPECS);
    assertSpecsConforming(out);
    for (const key of ['pointSize', 'exposure', 'bloom', 'trails', 'additive', ...READING_KEYS]) {
      if (Object.hasOwn(corners[slot], key)) {
        const expected = typeof corners[slot][key] === 'boolean'
          ? corners[slot][key]
          : snapScalar(PARAM_SPECS[key], corners[slot][key]);
        assert.equal(out[key], expected, `corner ${slot} mismatch on ${key}`);
      }
    }
  }
});

test('blendLooks interpolates midpoint bilinearly and snaps onto step grid', () => {
  const corners = {
    tl: { exposure: 1.0, bloom: 0.0, 'duotone.hue': 0, readRgb: 1, readDepth: 0, 'ghost.amount': 0, 'contour.amount': 0, 'blackwall.amount': 0 },
    tr: { exposure: 2.0, bloom: 0.4, 'duotone.hue': 40, readRgb: 0, readDepth: 1, 'ghost.amount': 0, 'contour.amount': 0, 'blackwall.amount': 0 },
    bl: { exposure: 3.0, bloom: 0.8, 'duotone.hue': 80, readRgb: 0, readDepth: 0, 'ghost.amount': 1, 'contour.amount': 0, 'blackwall.amount': 0 },
    br: { exposure: 4.0, bloom: 1.0, 'duotone.hue': 120, readRgb: 0, readDepth: 0, 'ghost.amount': 0, 'contour.amount': 0, 'blackwall.amount': 1 },
  };
  const mid = blendLooks(corners, 0.5, 0.5, PARAM_SPECS);
  assertSpecsConforming(mid);
  assert.equal(mid.exposure, snapScalar(PARAM_SPECS.exposure, 2.5));
  assert.equal(mid.bloom, snapScalar(PARAM_SPECS.bloom, 0.55));
  assert.equal(mid['duotone.hue'], 60);
  assert.equal(mid.readRgb, 0.25);
  assert.equal(mid.readDepth, 0.25);
  assert.equal(mid['ghost.amount'], 0.25);
  assert.equal(mid['blackwall.amount'], 0.25);

  // Off-grid fractional coordinate snaps cleanly.
  const frac = blendLooks(corners, 0.333, 0.667, PARAM_SPECS);
  assertSpecsConforming(frac);
  // Clamping out-of-range coordinates.
  assert.deepEqual(blendLooks(corners, -2, -5, PARAM_SPECS), blendLooks(corners, 0, 0, PARAM_SPECS));
  assert.deepEqual(blendLooks(corners, 3, 9, PARAM_SPECS), blendLooks(corners, 1, 1, PARAM_SPECS));
});

test('blendLooks keeps degenerate reading weights coherent', () => {
  const zeroCorner = { readRgb: 0, readDepth: 0, 'ghost.amount': 0, 'contour.amount': 0, 'blackwall.amount': 0 };
  const fromZero = blendLooks({ tl: zeroCorner, tr: zeroCorner, bl: zeroCorner, br: zeroCorner }, 0.5, 0.5, PARAM_SPECS);
  assertSpecsConforming(fromZero);
  assert.equal(fromZero.readRgb, 1);

  const hotCorner = { readRgb: 1, readDepth: 1, 'ghost.amount': 1, 'contour.amount': 0, 'blackwall.amount': 1 };
  const fromHot = blendLooks({ tl: hotCorner, tr: hotCorner, bl: hotCorner, br: hotCorner }, 0.5, 0.5, PARAM_SPECS);
  assertSpecsConforming(fromHot);
  assert.ok(readingSum(fromHot) <= 1.05);
});

// ---------- mutateLook & describeLookTraits tests ----------

test('mutateLook is deterministic by seed and respects zero-chaos identity', () => {
  const base = { ...loadPreset('blackwall'), tilt: 12, near: 0.8, spin: true };
  const runA = mutateLook(base, PARAM_SPECS, { chaos: 0.6, seed: 42, count: 6 });
  const runB = mutateLook(base, PARAM_SPECS, { chaos: 0.6, seed: 42, count: 6 });
  const runC = mutateLook(base, PARAM_SPECS, { chaos: 0.6, seed: 43, count: 6 });

  assert.equal(runA.length, 6);
  assert.deepEqual(runA, runB);
  assert.notDeepEqual(runA, runC);

  // Zero chaos returns exact sanitized copies with framing stripped.
  const identity = mutateLook(base, PARAM_SPECS, { chaos: 0, seed: 99, count: 6 });
  assert.equal(identity.length, 6);
  for (const variant of identity) {
    assertSpecsConforming(variant);
    assert.equal(variant.pointSize, snapScalar(PARAM_SPECS.pointSize, base.pointSize));
    assert.equal(variant.exposure, snapScalar(PARAM_SPECS.exposure, base.exposure));
    assert.equal(variant['blackwall.amount'], 1);
    assert.equal(variant['glitch.amount'], 0.18);
  }

  assert.deepEqual(mutateLook(base, PARAM_SPECS, { chaos: 0.5, seed: 1, count: 0 }), []);
});

test('mutateLook enforces bounds, step grid, framing exclusion, and batch diversity across chaos levels', () => {
  const base = loadPreset('ember');
  for (const chaos of [0.1, 0.5, 1.0]) {
    const variants = mutateLook(base, PARAM_SPECS, { chaos, seed: 7 + Math.round(chaos * 10), count: 6 });
    assert.equal(variants.length, 6);
    const serialized = new Set();
    for (const v of variants) {
      assertSpecsConforming(v);
      serialized.add(JSON.stringify(v));
      const traits = describeLookTraits(v, base);
      assert.equal(traits.swatch.length, 3);
      assert.ok(traits.swatch.every((c) => /^hsl\(\d+ \d+% \d+%\)$/.test(c)));
      assert.ok(traits.tags.length >= 1 && traits.tags.length <= 3);
      assert.ok(traits.tags.every((t) => /^[a-z]+$/.test(t)));
    }
    assert.ok(serialized.size >= 5, `expected diverse variants at chaos=${chaos}, got ${serialized.size} unique`);
  }
});

// ---------- Camera choreography generator tests ----------

test('generateOrbit360 orbits smoothly around center with constant radius and unit quaternions', () => {
  const center = [0, 0, -2.2];
  const startPos = [0, 0.4, 1.6];
  const keys = generateOrbit360({ center, startPos, fov: 45, startSec: 2, durationSec: 8, steps: 16, turns: 1 });

  assertValidCameraTrack(keys, 17);
  assert.equal(keys[0].t, 2);
  assert.equal(keys.at(-1).t, 10);

  const expectedRadius = Math.hypot(startPos[0] - center[0], startPos[2] - center[2]);
  for (const k of keys) {
    const r = Math.hypot(k.value.position[0] - center[0], k.value.position[2] - center[2]);
    assert.ok(Math.abs(r - expectedRadius) < 1e-6, `radius drifted: ${r} vs ${expectedRadius}`);
    assert.ok(Math.abs(k.value.position[1] - startPos[1]) < 1e-6, 'height should stay constant');
    assert.equal(k.value.fov, 45);
    assertCameraLooksAt(k.value, center);
  }
  // Full turn returns to startPos.
  for (let a = 0; a < 3; a++) {
    assert.ok(Math.abs(keys[0].value.position[a] - startPos[a]) < 1e-6);
    assert.ok(Math.abs(keys.at(-1).value.position[a] - startPos[a]) < 1e-6);
  }
});

test('generateDollyZoom preserves dist * tan(fov / 2) constant across every keyframe', () => {
  const center = [0.2, -0.1, -2.5];
  const startPos = [0.2, 0.3, 1.5];
  const startFov = 54;
  const endFov = 22;
  const keys = generateDollyZoom({ center, startPos, startFov, endFov, startSec: 1, durationSec: 4, steps: 12 });

  assertValidCameraTrack(keys, 13);
  assert.equal(keys[0].t, 1);
  assert.equal(keys.at(-1).t, 5);
  assert.equal(keys[0].value.fov, startFov);
  assert.equal(keys.at(-1).value.fov, endFov);

  const d0 = Math.hypot(startPos[0] - center[0], startPos[1] - center[1], startPos[2] - center[2]);
  const expectedConst = d0 * Math.tan((startFov * Math.PI) / 360);

  let prevDist = 0;
  for (const k of keys) {
    const dist = Math.hypot(
      k.value.position[0] - center[0],
      k.value.position[1] - center[1],
      k.value.position[2] - center[2],
    );
    const invariant = dist * Math.tan((k.value.fov * Math.PI) / 360);
    assert.ok(Math.abs(invariant - expectedConst) < 1e-6,
      `Vertigo invariant drifted: ${invariant} vs ${expectedConst}`);
    assert.ok(dist > prevDist, 'narrowing FOV must dolly camera further back');
    prevDist = dist;
    assertCameraLooksAt(k.value, center);
  }
});

test('generateHandheldDrift is deterministic by seed, bounded, and preserves unit quaternions', () => {
  const basePose = { position: [0.5, 0.2, 1.8], quaternion: [0, 0, 0, 1], fov: 48 };
  const a = generateHandheldDrift({ basePose, startSec: 0, durationSec: 6, steps: 18, amplitudeM: 0.12, rotDeg: 3, seed: 17 });
  const b = generateHandheldDrift({ basePose, startSec: 0, durationSec: 6, steps: 18, amplitudeM: 0.12, rotDeg: 3, seed: 17 });
  const c = generateHandheldDrift({ basePose, startSec: 0, durationSec: 6, steps: 18, amplitudeM: 0.12, rotDeg: 3, seed: 18 });

  assertValidCameraTrack(a, 19);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);

  let moved = false;
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    assert.ok(Math.abs(k.value.position[0] - basePose.position[0]) <= 0.12 + 1e-9);
    assert.ok(Math.abs(k.value.position[1] - basePose.position[1]) <= 0.12 + 1e-9);
    assert.ok(Math.abs(k.value.position[2] - basePose.position[2]) <= 0.12 + 1e-9);
    if (Math.abs(k.value.position[0] - basePose.position[0]) > 1e-3) moved = true;
    if (i > 0) {
      const dot = k.value.quaternion.reduce((s, v, idx) => s + v * a[i - 1].value.quaternion[idx], 0);
      assert.ok(dot >= 0, 'adjacent handheld quaternions should remain sign-aligned');
    }
  }
  assert.ok(moved, 'handheld drift must move camera position');

  // Zero amplitude + zero rotation locks on basePose.
  const still = generateHandheldDrift({ basePose, amplitudeM: 0, rotDeg: 0, steps: 4, seed: 5 });
  for (const k of still) {
    assert.deepEqual(k.value.position, basePose.position);
    assert.deepEqual(k.value.quaternion, basePose.quaternion);
  }
});

test('generatePendulumArc sweeps symmetric arcDeg around startPos at constant radius', () => {
  const center = [0, 0, -2.2];
  const startPos = [0, 0.2, 1.8];
  const arcDeg = 80;
  const keys = generatePendulumArc({ center, startPos, fov: 50, startSec: 0, durationSec: 8, arcDeg, steps: 16 });

  assertValidCameraTrack(keys, 17);
  const r0 = Math.hypot(startPos[0] - center[0], startPos[2] - center[2]);
  const a0 = Math.atan2(startPos[0] - center[0], startPos[2] - center[2]);
  let minAngle = Infinity;
  let maxAngle = -Infinity;

  for (const k of keys) {
    const r = Math.hypot(k.value.position[0] - center[0], k.value.position[2] - center[2]);
    assert.ok(Math.abs(r - r0) < 1e-6);
    const angle = Math.atan2(k.value.position[0] - center[0], k.value.position[2] - center[2]) - a0;
    minAngle = Math.min(minAngle, angle);
    maxAngle = Math.max(maxAngle, angle);
    assertCameraLooksAt(k.value, center);
  }
  const sweepDeg = ((maxAngle - minAngle) * 180) / Math.PI;
  assert.ok(Math.abs(sweepDeg - arcDeg) < 1e-5, `expected sweep ${arcDeg} deg, got ${sweepDeg}`);
  for (let a = 0; a < 3; a++) {
    assert.ok(Math.abs(keys[0].value.position[a] - startPos[a]) < 1e-6);
    assert.ok(Math.abs(keys.at(-1).value.position[a] - startPos[a]) < 1e-6);
  }
});

test('generateBeatCuts jumps on beat timestamps using valid hold easing handles', () => {
  const center = [0, 0, -2.2];
  const basePose = { position: [0, 0.1, 1.6], quaternion: [0, 0, 0, 1], fov: 50 };
  assert.deepEqual(generateBeatCuts({ center, basePose, beatTimesSec: [] }), []);

  // Unsorted with near-duplicate timestamp.
  const beats = [2.5, 0.5, 1.25, 1.25001, 3.75];
  const keys = generateBeatCuts({ center, basePose, beatTimesSec: beats, fovRange: [28, 64], seed: 9 });
  assertValidCameraTrack(keys, 4);
  assert.deepEqual(keys.map((k) => k.t), [0.5, 1.25, 2.5, 3.75]);

  for (let i = 0; i < keys.length; i++) {
    assert.ok(keys[i].value.fov >= 28 && keys[i].value.fov <= 64);
    assertCameraLooksAt(keys[i].value, center);
    if (i < keys.length - 1) {
      assert.deepEqual(keys[i].easeOut, [[1, 0]]);
      assert.deepEqual(keys[i + 1].easeIn, [[1, 0]]);
      // Hold curve stays near 0 halfway through the beat interval.
      assert.ok(easeAt(keys[i].easeOut, keys[i + 1].easeIn, 0.5) < 0.02);
    }
  }
  // Deterministic by seed.
  assert.deepEqual(
    keys,
    generateBeatCuts({ center, basePose, beatTimesSec: beats, fovRange: [28, 64], seed: 9 }),
  );
});

// ---------- Lightweight headless DOM widget smoke tests ----------

function withFakeDom(fn) {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.id = '';
      this.width = 272;
      this.height = 168;
      this.parent = null;
    }

    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      return child;
    }

    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }

    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }

    remove() {
      if (!this.parent) return;
      const i = this.parent.children.indexOf(this);
      if (i >= 0) this.parent.children.splice(i, 1);
      this.parent = null;
    }

    setAttribute(k, v) { this.attributes.set(k, String(v)); }

    getAttribute(k) { return this.attributes.get(k) ?? null; }

    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(listener);
    }

    removeEventListener(type, listener) {
      const list = this.listeners.get(type);
      if (!list) return;
      const i = list.indexOf(listener);
      if (i >= 0) list.splice(i, 1);
    }

    dispatch(type, event = {}) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }

    getBoundingClientRect() { return { left: 0, top: 0, width: this.width, height: this.height }; }
  }

  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const head = new FakeElement('head');
  globalThis.Option = function Option(text, value) {
    const el = new FakeElement('option');
    el.textContent = text;
    el.value = value ?? text;
    return el;
  };
  globalThis.document = {
    head,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => head.children.find((c) => c.id === id) ?? null,
  };
  try {
    fn(FakeElement);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Option = prevOption;
  }
}

test('createMorphPad, createLookBreeder, and createChoreoControls wire events cleanly', () => {
  withFakeDom(() => {
    const presets = DEFAULT_MORPH_CORNERS.map((name) => ({ name, values: loadPreset(name) }));
    const previews = [];
    const commits = [];
    const keyed = [];
    const pad = createMorphPad({
      getPresets: () => presets,
      getParamSpecs: () => PARAM_SPECS,
      preview: (v) => previews.push(v),
      commit: (v) => commits.push(v),
      keyMorph: (v) => keyed.push(v),
    });

    const canvas = pad.element.children[1];
    canvas.dispatch('pointerdown', { clientX: 68, clientY: 84, pointerId: 1 });
    canvas.dispatch('pointermove', { clientX: 136, clientY: 84, pointerId: 1 });
    canvas.dispatch('pointerup', { clientX: 136, clientY: 84, pointerId: 1 });
    assert.equal(previews.length, 2, 'drag previews live without committing');
    assert.equal(commits.length, 1, 'pointerup commits exactly one undo step');
    assertSpecsConforming(commits[0]);

    const keyBtn = pad.element.children[3].children[1];
    keyBtn.dispatch('click');
    assert.equal(keyed.length, 1);
    pad.destroy();

    const adopted = [];
    const breederPreviews = [];
    const base = loadPreset('blackwall');
    const breeder = createLookBreeder({
      getBaseValues: () => base,
      getParamSpecs: () => PARAM_SPECS,
      preview: (v) => breederPreviews.push(v),
      adopt: (v) => adopted.push(v),
    });
    const variants = breeder.mutate(11);
    assert.equal(variants.length, 6);
    const grid = breeder.element.children[1];
    assert.equal(grid.children.length, 6);
    grid.children[2].dispatch('pointerenter');
    grid.children[2].dispatch('pointerleave');
    assert.equal(breederPreviews.length, 2, 'hover previews variant then restores snapshot');
    grid.children[2].dispatch('click');
    assert.equal(adopted.length, 1);
    assert.deepEqual(adopted[0], variants[2]);
    breeder.destroy();

    const applied = [];
    const choreo = createChoreoControls({
      getCenter: () => [0, 0, -2.2],
      getCurrentPose: () => ({ position: [0, 0.1, 1.6], quaternion: [0, 0, 0, 1], fov: 50 }),
      getPlayheadSec: () => 1.5,
      getBeatTimesSec: () => [1.5, 2.0, 2.5, 3.0],
      applyKeys: (keys) => applied.push(keys),
    });
    for (const move of CHOREO_MOVES) {
      choreo.setMove(move);
      const keys = choreo.generate();
      assertValidCameraTrack(keys, 3);
    }
    assert.equal(applied.length, CHOREO_MOVES.length);
    choreo.destroy();
  });
});
