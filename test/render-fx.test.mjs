import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { cloudSpine } from '../web/cloud-shader.js';
import { gradeSpine } from '../web/grade-shader.js';
import { moshSpine } from '../web/mosh-shader.js';
import { assembleShaders } from '../web/shader-assembly.js';
import { tableFromPackages } from '../web/effect-manifests.js';
import { doorRefusal } from '../server/effect-door.js';
import {
  encodeMessage, MessageParser, TYPE_COLOR, TYPE_FRAME, TYPE_HELLO, TYPE_IR, TYPE_KEY,
} from '../server/protocol.js';
import { forgetCapture, openCapture } from '../server/capture.js';
import { DEPTH_H, DEPTH_W, POINTS } from '../web/format.js';
import { unprojectPixel } from '../web/crop-box.js';
import { buildRibbonSegments, createRibbonOverlay, RIBBON_DEFAULTS } from '../web/ribbons.js';
import { createKineticParticles, curlField, KINETIC_DEFAULTS } from '../web/kinetic-particles.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN = join(ROOT, 'effects-builtin');
const SPINES = { cloud: cloudSpine, grade: gradeSpine, mosh: moshSpine };
const INTRINSICS = { fx: 366, fy: 366, cx: 256, cy: 212 };

function loadPackages() {
  return readdirSync(BUILTIN, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((id) => {
      const dir = join(BUILTIN, id);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      const chunks = {};
      for (const c of manifest.chunks ?? []) chunks[c.file] = readFileSync(join(dir, c.file), 'utf8');
      return { id, manifest, chunks };
    });
}

function makeFlatDepth(mm = 1800) {
  const buf = new Uint16Array(POINTS);
  buf.fill(mm);
  return buf;
}

// ---- 1. Built-in effect packages: relight & infrared ----

test('relight and infrared packages pass effect-door and assemble with zero-draw guards', () => {
  const packages = loadPackages();
  const relight = packages.find((p) => p.id === 'relight');
  const infrared = packages.find((p) => p.id === 'infrared');
  assert.ok(relight, 'effects-builtin/relight is present');
  assert.ok(infrared, 'effects-builtin/infrared is present');

  assert.equal(doorRefusal(relight, { beside: packages.filter((p) => p.id !== 'relight'), spines: SPINES }), null);
  assert.equal(doorRefusal(infrared, { beside: packages.filter((p) => p.id !== 'infrared'), spines: SPINES }), null);

  const built = assembleShaders(SPINES, packages);
  const { vertexShader: vert, fragmentShader: frag } = built.cloud;

  // Relight varyings, normal computation, helper, and zero-draw guard.
  assert.ok(vert.includes('out vec3 vRelightNormal;'));
  assert.ok(vert.includes('out vec3 vRelightPos;'));
  assert.ok(vert.includes('vRelightNormal = vec3(0.0, 0.0, 1.0);'));
  assert.ok(vert.includes('if (relight > 0.0) {'));
  assert.ok(frag.includes('in vec3 vRelightNormal;'));
  assert.ok(frag.includes('vec3 relightTint(float hueRad)'));
  assert.ok(frag.includes('if (relight > 0.0) {'));
  assert.ok(frag.indexOf('vec3 relightTint(float hueRad)') < frag.indexOf('void main() {'));

  // Infrared varying, incidence computation, and zero-draw guard.
  assert.ok(vert.includes('out float vIrIncidence;'));
  assert.ok(vert.includes('vIrIncidence = 1.0;'));
  assert.ok(vert.includes('if (infrared > 0.0) {'));
  assert.ok(frag.includes('in float vIrIncidence;'));
  assert.ok(frag.includes('if (infrared > 0.0) {'));

  // Registry conversion preserves transforms, inert masters, and dependent hierarchy.
  const table = tableFromPackages([relight, infrared], []);
  assert.equal(table['relight.amount'].def, 0);
  assert.equal(table['relight.azimuth'].transform, 'degToRad');
  assert.equal(table['relight.elevation'].transform, 'degToRad');
  assert.equal(table['relight.hue'].transform, 'degToRad');
  assert.equal(table['relight.flashlight'].under, 'relight.amount');
  assert.equal(table['infrared.amount'].def, 0);
  assert.equal(table['infrared.contrast'].under, 'infrared.amount');
  assert.equal(table['infrared.falloff'].under, 'infrared.amount');
  assert.equal(table['infrared.glow'].under, 'infrared.amount');
  assert.equal(table['infrared.amount'].reading, undefined,
    'infrared stays out of the 5-reading all-or-none preset gate');
});

// ---- 2. Protocol TYPE_IR = 5 ----

test('TYPE_IR is distinct, round-trips through MessageParser, and is skipped cleanly by capture indexing', async () => {
  assert.equal(TYPE_IR, 5);
  assert.equal(new Set([TYPE_HELLO, TYPE_FRAME, TYPE_COLOR, TYPE_KEY, TYPE_IR]).size, 5);

  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const irPayload = Buffer.alloc(8 + fakeJpeg.length);
  irPayload.writeBigUInt64LE(4242n, 0);
  fakeJpeg.copy(irPayload, 8);
  const wire = encodeMessage(TYPE_IR, irPayload);

  const parser = new MessageParser();
  const parsed = [];
  for (let i = 0; i < wire.length; i += 3) {
    parsed.push(...parser.push(wire.subarray(i, Math.min(wire.length, i + 3))));
  }
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].type, TYPE_IR);
  assert.equal(parsed[0].payload.readBigUInt64LE(0), 4242n);
  assert.deepEqual(parsed[0].payload.subarray(8), fakeJpeg);

  // Verify an existing capture reader tolerates interleaved TYPE_IR packets in a .knct file.
  const dir = await mkdtemp(join(tmpdir(), 'braindance-ir-capture-'));
  try {
    const file = join(dir, 'with-ir.knct');
    const hello = encodeMessage(TYPE_HELLO, Buffer.from(JSON.stringify({
      fx: 366, fy: 366, cx: 256, cy: 212,
    })));
    const depthBytes = POINTS * 2;
    const framePayload = Buffer.alloc(16 + depthBytes);
    framePayload.writeUInt32LE(depthBytes, 0);
    framePayload.writeUInt32LE(0, 4);
    framePayload.writeBigUInt64LE(1000n, 8);
    const frame = encodeMessage(TYPE_FRAME, framePayload);

    await writeFile(file, Buffer.concat([hello, frame, wire, frame]));
    const cap = await openCapture(file);
    try {
      assert.equal(cap.frameCount, 2, 'TYPE_IR interleaved in a .knct stream does not disturb frame indexing');
    } finally {
      forgetCapture(file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- 3. Topographic Scanline Ribbons (web/ribbons.js) ----

test('buildRibbonSegments generates exact grid segments and breaks cleanly on holes and depth jumps', () => {
  assert.equal(RIBBON_DEFAULTS.enabled, false);
  const flat = makeFlatDepth(2000);

  // Horizontal only at stride 16: ceil(424/16) = 27 rows * 511 segments/row = 13797.
  const h = buildRibbonSegments(flat, null, INTRINSICS, { stride: 16, axis: 'h', edgeTol: 120, colorMode: 'cyan' });
  const expectedHRows = Math.ceil(DEPTH_H / 16);
  assert.equal(h.segmentCount, expectedHRows * (DEPTH_W - 1));
  assert.equal(h.vertexCount, h.segmentCount * 2);

  // Verify first vertex matches unprojectPixel exactly.
  const p0 = unprojectPixel(0, 0, 2.0, INTRINSICS);
  assert.ok(Math.abs(h.positions[0] - p0.x) < 1e-5);
  assert.ok(Math.abs(h.positions[1] - p0.y) < 1e-5);
  assert.ok(Math.abs(h.positions[2] - p0.z) < 1e-5);

  // Vertical and both axes.
  const v = buildRibbonSegments(flat, null, INTRINSICS, { stride: 16, axis: 'v', edgeTol: 120, colorMode: 'crimson' });
  const expectedVCols = Math.ceil(DEPTH_W / 16);
  assert.equal(v.segmentCount, expectedVCols * (DEPTH_H - 1));

  const both = buildRibbonSegments(flat, null, INTRINSICS, { stride: 16, axis: 'both', edgeTol: 120, colorMode: 'depth' });
  assert.equal(both.segmentCount, h.segmentCount + v.segmentCount);

  // Plant a depth hole (0) at (row 0, col 10) and a step jump (+500mm > edgeTol 120) at (row 0, col 100..511).
  const broken = makeFlatDepth(2000);
  broken[10] = 0; // breaks 2 segments: (9->10) and (10->11)
  for (let c = 100; c < DEPTH_W; c++) broken[c] = 2500; // breaks 1 segment: (99->100)
  const res = buildRibbonSegments(broken, null, INTRINSICS, { stride: 16, axis: 'h', edgeTol: 120, colorMode: 'cyan' });
  assert.equal(res.segmentCount, h.segmentCount - 3, 'one hole drops 2 segments and one depth cliff drops 1');

  // RGB color mode samples exact colour pixels and falls back cleanly when colour is absent.
  const rgba = new Uint8Array(POINTS * 4);
  rgba[0] = 255; rgba[1] = 128; rgba[2] = 0; rgba[3] = 255;
  rgba[4] = 0; rgba[5] = 255; rgba[6] = 64; rgba[7] = 255;
  const rgbSeg = buildRibbonSegments(flat, rgba, INTRINSICS, { stride: 64, axis: 'h', colorMode: 'rgb' });
  assert.ok(Math.abs(rgbSeg.colors[0] - 1) < 1e-5);
  assert.ok(Math.abs(rgbSeg.colors[1] - 128 / 255) < 1e-5);
  assert.ok(Math.abs(rgbSeg.colors[2] - 0) < 1e-5);
  assert.ok(Math.abs(rgbSeg.colors[4] - 1) < 1e-5);

  // Malformed / empty inputs return 0 segments without throwing.
  assert.equal(buildRibbonSegments(null, null, INTRINSICS, { axis: 'h' }).segmentCount, 0);
  assert.equal(buildRibbonSegments(new Uint16Array(10), null, INTRINSICS, { axis: 'h' }).segmentCount, 0);
  assert.equal(buildRibbonSegments(flat, null, { fx: 0, fy: 366, cx: 256, cy: 212 }, { axis: 'h' }).segmentCount, 0);
  assert.equal(buildRibbonSegments(new Uint16Array(POINTS), null, INTRINSICS, { axis: 'h' }).segmentCount, 0);
});

test('createRibbonOverlay manages scene lifecycle, transform, visibility, and disposal', () => {
  const scene = new THREE.Scene();
  const overlay = createRibbonOverlay(scene);
  assert.equal(scene.children.length, 1);
  assert.equal(overlay.lines.visible, false);

  const flat = makeFlatDepth(1500);
  assert.equal(overlay.update(flat, null, INTRINSICS, { enabled: false, stride: 16 }), 0);
  assert.equal(overlay.lines.visible, false);

  const count = overlay.update(flat, null, INTRINSICS, { enabled: true, stride: 32, axis: 'h', opacity: 0.6, colorMode: 'depth' });
  assert.ok(count > 0);
  assert.equal(overlay.getSegmentCount(), count);
  assert.equal(overlay.lines.visible, true);

  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0, -0.1));
  overlay.setTransform(q, [1, 2, -3], [0, 0.5, 0]);
  assert.equal(overlay.object.position.x, 1);
  assert.equal(overlay.object.position.y, 2);
  assert.equal(overlay.object.position.z, -3);

  overlay.dispose();
  assert.equal(scene.children.length, 0);
});

// ---- 4. Kinetic Particle Shedding (web/kinetic-particles.js) ----

test('curlField is smooth, finite, and analytically divergence-free', () => {
  const eps = 1e-4;
  const pts = [
    [0.2, -0.3, -1.8, 0.5],
    [-1.1, 0.7, -2.4, 2.3],
    [0.85, 0.12, -0.95, 4.7],
  ];
  for (const [x, y, z, t] of pts) {
    const cxP = curlField(x + eps, y, z, t).x;
    const cxM = curlField(x - eps, y, z, t).x;
    const cyP = curlField(x, y + eps, z, t).y;
    const cyM = curlField(x, y - eps, z, t).y;
    const czP = curlField(x, y, z + eps, t).z;
    const czM = curlField(x, y, z - eps, t).z;
    const div = (cxP - cxM + cyP - cyM + czP - czM) / (2 * eps);
    assert.ok(Number.isFinite(div), 'divergence is finite');
    assert.ok(Math.abs(div) < 1e-4, `curlField divergence at (${x},${y},${z}) was ${div}, expected ~0`);
  }
});

test('createKineticParticles spawns on motion, ignores static/discontinuities, bounces off floor, and expires', () => {
  assert.equal(KINETIC_DEFAULTS.enabled, false);
  const scene = new THREE.Scene();
  const sim = createKineticParticles(scene, { maxParticles: 512 });
  assert.equal(scene.children.length, 1);

  const prev = makeFlatDepth(2000);
  const same = makeFlatDepth(2000);

  // Disabled spawns nothing.
  assert.equal(sim.step(1 / 30, prev, same, INTRINSICS, { enabled: false }), 0);

  // Static scene spawns nothing.
  assert.equal(sim.step(1 / 30, prev, same, INTRINSICS, { enabled: true, threshold: 400 }), 0);

  // Discontinuity jump (>= snapDelta = 250mm) spawns nothing.
  const cliff = makeFlatDepth(2600);
  assert.equal(sim.step(1 / 30, prev, cliff, INTRINSICS, { enabled: true, threshold: 400, snapDelta: 250 }), 0);

  // Coherent fast motion: 40mm over 1/30s = 1200 mm/s (> threshold 400, < snapDelta 250).
  const moving = makeFlatDepth(1960);
  const floorY = -0.25;
  const spawned = sim.step(1 / 30, prev, moving, INTRINSICS, {
    enabled: true,
    threshold: 400,
    curl: 0.6,
    gravity: 6.0,
    lifeSec: 0.5,
    floorY,
    size: 5,
    maxSpawnPerStep: 80,
  });
  assert.ok(spawned > 0 && spawned <= 80, `expected 1..80 spawned particles, got ${spawned}`);
  assert.equal(sim.getCount(), spawned);
  assert.equal(sim.points.visible, true);

  // Step forward with strong gravity and static frames: every particle must stay >= floorY.
  for (let i = 0; i < 12; i++) {
    sim.step(1 / 30, same, same, INTRINSICS, {
      enabled: true,
      threshold: 400,
      curl: 0.3,
      gravity: 9.8,
      lifeSec: 0.5,
      floorY,
      restitution: 0.5,
    });
    const pos = sim.getPositions();
    for (let k = 1; k < pos.length; k += 3) {
      assert.ok(Number.isFinite(pos[k]), 'particle y is finite');
      assert.ok(pos[k] >= floorY - 1e-6, `particle y=${pos[k]} fell below floorY=${floorY}`);
    }
  }

  // Advance well past max particle lifetime (lifeSec * 1.3 = 0.65s); all particles expire.
  for (let i = 0; i < 30; i++) {
    sim.step(1 / 30, same, same, INTRINSICS, { enabled: true, lifeSec: 0.5, floorY });
  }
  assert.equal(sim.getCount(), 0, 'particles expire cleanly after lifeSec');
  assert.equal(sim.points.visible, false);

  // Invalid dt / null inputs do not throw; clear and dispose work cleanly.
  sim.step(1 / 30, prev, moving, INTRINSICS, { enabled: true, threshold: 400, maxSpawnPerStep: 20 });
  assert.ok(sim.getCount() > 0);
  sim.step(0, null, null, null, { enabled: true });
  sim.step(NaN, null, null, null, { enabled: true });
  sim.clear();
  assert.equal(sim.getCount(), 0);

  sim.dispose();
  assert.equal(scene.children.length, 0);
});
