// Unit and integration tests for Axis 6: stereoscopic rendering, sculpted PLY/GLB mesh export,
// self-contained WebGL2/WebXR HTML postcards, and external depth -> .knct importing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as THREE from 'three';

import {
  computeStereoCameras, createStereoView, STEREO_DEFAULTS, STEREO_MODES,
} from '../web/stereo-view.js';
import {
  encodeGlb, encodePly, extractSculptedPoints,
} from '../web/mesh-export.js';
import {
  buildPostcardHtml, decodeDepthRle, encodeDepthRle,
} from '../web/postcard-export.js';
import { tiltQuaternion } from '../web/world-tilt.js';
import { unprojectPixel } from '../web/crop-box.js';
import { CAPTURE_FORMAT, DEPTH_H, DEPTH_W } from '../web/format.js';
import {
  cloudExtent, decimatePayload, forgetCapture, openCapture,
} from '../server/capture.js';
import {
  encodeBaselineJpeg, generateDemoFrame, importDepth, parsePgm, resampleDepthU16,
} from '../tools/import-depth.mjs';

const execFileAsync = promisify(execFile);
const near = (a, b, tol = 1e-5) => Math.abs(a - b) <= tol;

/** Projects a world point through a stereo eye `{ position, quaternion, projectionMatrix }`. */
function projectPoint(eye, worldPt) {
  const cam = new THREE.PerspectiveCamera();
  cam.position.fromArray(eye.position);
  cam.quaternion.fromArray(eye.quaternion);
  cam.updateMatrixWorld(true);
  const view = cam.matrixWorldInverse;
  const proj = new THREE.Matrix4().fromArray(eye.projectionMatrix);
  const v = new THREE.Vector4(worldPt[0], worldPt[1], worldPt[2], 1);
  v.applyMatrix4(view).applyMatrix4(proj);
  return [v.x / v.w, v.y / v.w, v.z / v.w];
}

// ============================================================================
// 1. Stereoscopic 3D Mode (web/stereo-view.js)
// ============================================================================

test('STEREO_MODES and STEREO_DEFAULTS are frozen and expose the four modes', () => {
  assert.ok(Object.isFrozen(STEREO_MODES));
  assert.ok(Object.isFrozen(STEREO_DEFAULTS));
  assert.deepEqual([...STEREO_MODES], ['off', 'anaglyph', 'sbs', 'crosseye']);
  assert.equal(STEREO_DEFAULTS.mode, 'off');
  assert.equal(STEREO_DEFAULTS.ipd, 0.064);
  assert.equal(STEREO_DEFAULTS.convergence, 2.5);
});

test('computeStereoCameras places eyes along rotated right axis with zero parallax at convergence', () => {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.55, 0.1, 'YXZ'));
  const pos = new THREE.Vector3(1.2, 0.4, 2.1);
  const cam = {
    position: pos,
    quaternion: q,
    fov: 50,
    aspect: 16 / 9,
    near: 0.05,
    far: 60,
  };
  const ipd = 0.064;
  const conv = 2.5;
  const stereo = computeStereoCameras(cam, ipd, conv);

  // Eye separation equals ipd along the rotated +X axis.
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  const leftPos = new THREE.Vector3(...stereo.left.position);
  const rightPos = new THREE.Vector3(...stereo.right.position);
  assert.ok(near(leftPos.distanceTo(rightPos), ipd, 1e-6));
  const mid = leftPos.clone().add(rightPos).multiplyScalar(0.5);
  assert.ok(mid.distanceTo(pos) < 1e-6);
  const dir = rightPos.clone().sub(leftPos).normalize();
  assert.ok(dir.distanceTo(right) < 1e-6);

  // A world point on the optical axis at `convergence` projects to NDC x = 0 in both eyes.
  const atFocus = pos.clone().addScaledVector(forward, conv).toArray();
  const ndcL = projectPoint(stereo.left, atFocus);
  const ndcR = projectPoint(stereo.right, atFocus);
  assert.ok(near(ndcL[0], 0, 1e-5), `left eye convergence x=${ndcL[0]}`);
  assert.ok(near(ndcR[0], 0, 1e-5), `right eye convergence x=${ndcR[0]}`);
  assert.ok(near(ndcL[1], 0, 1e-5));
  assert.ok(near(ndcR[1], 0, 1e-5));

  // Closer than convergence -> crossed disparity (L > 0, R < 0); farther -> uncrossed (L < 0, R > 0).
  const closer = pos.clone().addScaledVector(forward, conv * 0.5).toArray();
  const farther = pos.clone().addScaledVector(forward, conv * 2.0).toArray();
  assert.ok(projectPoint(stereo.left, closer)[0] > 0);
  assert.ok(projectPoint(stereo.right, closer)[0] < 0);
  assert.ok(projectPoint(stereo.left, farther)[0] < 0);
  assert.ok(projectPoint(stereo.right, farther)[0] > 0);

  // Split aspect scaling halves horizontal frustum width.
  const split = computeStereoCameras(cam, ipd, conv, { aspectScale: 0.5 });
  const fullW = stereo.left.frustum.right - stereo.left.frustum.left;
  const splitW = split.left.frustum.right - split.left.frustum.left;
  assert.ok(near(splitW, fullW * 0.5, 1e-6));

  // Invalid inputs refuse loudly.
  assert.throws(() => computeStereoCameras(null), TypeError);
  assert.throws(() => computeStereoCameras(cam, -0.01, 2.5), RangeError);
  assert.throws(() => computeStereoCameras(cam, 0.064, 0), RangeError);
});

test('createStereoView drives off, anaglyph colorMask, sbs, and crosseye cleanly and restores state', () => {
  const events = [];
  const gl = {
    colorMask: (r, g, b, a) => events.push(['colorMask', r, g, b, a]),
  };
  let scissorEnabled = false;
  const viewport = new THREE.Vector4(0, 0, 1000, 500);
  const scissor = new THREE.Vector4(0, 0, 1000, 500);
  const renderer = {
    autoClear: true,
    getContext: () => gl,
    getSize: (out) => out.set(1000, 500),
    getViewport: (out) => out.copy(viewport),
    setViewport: (a, b, c, d) => {
      if (a instanceof THREE.Vector4) { viewport.copy(a); events.push(['viewport', a.x, a.y, a.z, a.w]); }
      else { viewport.set(a, b, c, d); events.push(['viewport', a, b, c, d]); }
    },
    getScissor: (out) => out.copy(scissor),
    setScissor: (a, b, c, d) => {
      if (a instanceof THREE.Vector4) { scissor.copy(a); events.push(['scissor', a.x, a.y, a.z, a.w]); }
      else { scissor.set(a, b, c, d); events.push(['scissor', a, b, c, d]); }
    },
    getScissorTest: () => scissorEnabled,
    setScissorTest: (v) => { scissorEnabled = Boolean(v); events.push(['scissorTest', scissorEnabled]); },
    clear: (c, d, s) => events.push(['clear', c, d, s]),
    clearDepth: () => events.push(['clearDepth']),
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render: (scene, cam) => events.push(['render', Number(cam.position.x.toFixed(4))]),
  };

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(50, 2, 0.05, 60);
  cam.position.set(0, 0, 2);

  const stereo = createStereoView(renderer, scene);
  assert.throws(() => stereo.setMode('invalid'), RangeError);
  assert.throws(() => stereo.setIpd(-1), RangeError);
  assert.throws(() => stereo.setConvergence(0), RangeError);

  // Off mode renders once with original camera.
  stereo.render(cam);
  assert.deepEqual(events, [['render', 0]]);

  // Anaglyph mode masks red for left eye (-0.032), clears depth, masks cyan for right (+0.032), restores all.
  events.length = 0;
  stereo.configure({ mode: 'anaglyph', ipd: 0.064, convergence: 2.5 });
  assert.deepEqual(stereo.getState(), { mode: 'anaglyph', ipd: 0.064, convergence: 2.5 });
  stereo.render(cam);
  assert.deepEqual(events, [
    ['colorMask', true, true, true, true],
    ['clear', true, true, true],
    ['colorMask', true, false, false, true],
    ['render', -0.032],
    ['clearDepth'],
    ['colorMask', false, true, true, true],
    ['render', 0.032],
    ['colorMask', true, true, true, true],
  ]);
  assert.equal(renderer.autoClear, true);

  // SBS renders left eye on [0..500] and right eye on [500..1000].
  events.length = 0;
  stereo.setMode('sbs');
  stereo.render(cam);
  const sbsRenders = events.filter((e) => e[0] === 'render').map((e) => e[1]);
  assert.deepEqual(sbsRenders, [-0.032, 0.032]);
  assert.equal(scissorEnabled, false);
  assert.equal(renderer.autoClear, true);

  // Cross-eye swaps eyes: right eye (+0.032) on left half, left eye (-0.032) on right half.
  events.length = 0;
  stereo.setMode('crosseye');
  stereo.render(cam);
  const crossRenders = events.filter((e) => e[0] === 'render').map((e) => e[1]);
  assert.deepEqual(crossRenders, [0.032, -0.032]);
  assert.equal(scissorEnabled, false);
});

// ============================================================================
// 2. Sculpted Point Extraction + PLY & GLB Export (web/mesh-export.js)
// ============================================================================

test('extractSculptedPoints matches unprojection, crop, levelling, and all displacements', () => {
  const width = 4;
  const height = 4;
  const intrinsics = { fx: 100, fy: 100, cx: 2, cy: 2 };
  const depth = new Uint16Array(width * height);
  const rgba = new Uint8Array(width * height * 4);

  // Populate 4 non-zero points and leave the rest 0 (no reading).
  depth[0 * width + 0] = 2000; // col 0, row 0 -> z = 2m
  depth[1 * width + 2] = 1500; // col 2, row 1 -> z = 1.5m
  depth[2 * width + 3] = 2500; // col 3, row 2 -> z = 2.5m
  depth[3 * width + 1] = 5500; // col 1, row 3 -> z = 5.5m (cropped by far=4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = (i * 17) & 255;
    rgba[i * 4 + 1] = (i * 31) & 255;
    rgba[i * 4 + 2] = (i * 53) & 255;
    rgba[i * 4 + 3] = 255;
  }

  const base = extractSculptedPoints({
    depth, width, height, rgba, intrinsics,
    crop: { crop: true, near: 0.5, far: 4.0, left: -5, right: 5, bottom: -5, top: 5 },
  });
  assert.equal(base.count, 3);
  assert.equal(base.positions.length, 9);
  assert.equal(base.colors.length, 9);

  // First point matches unprojectPixel(0, 0, 2.0, intrinsics).
  const expected0 = unprojectPixel(0, 0, 2.0, intrinsics);
  assert.ok(near(base.positions[0], expected0.x, 1e-5));
  assert.ok(near(base.positions[1], expected0.y, 1e-5));
  assert.ok(near(base.positions[2], expected0.z, 1e-5));
  assert.deepEqual([...base.colors.subarray(0, 3)], [0, 0, 0]);
  assert.deepEqual([...base.colors.subarray(3, 6)], [(6 * 17) & 255, (6 * 31) & 255, (6 * 53) & 255]);

  // Levelling quaternion rotates points identically to THREE.Vector3.applyQuaternion.
  const q = tiltQuaternion(13.5, 27, new THREE.Quaternion());
  const levelled = extractSculptedPoints({
    depth, width, height, rgba, intrinsics,
    levelQuaternion: q.toArray(),
    crop: { crop: true, near: 0.5, far: 4.0 },
  });
  const rotated0 = new THREE.Vector3(expected0.x, expected0.y, expected0.z).applyQuaternion(q);
  assert.ok(near(levelled.positions[0], rotated0.x, 1e-5));
  assert.ok(near(levelled.positions[1], rotated0.y, 1e-5));
  assert.ok(near(levelled.positions[2], rotated0.z, 1e-5));

  // Lattice at 1.0 snaps every coordinate to exact multiples of latticeCell in levelled space.
  const snapped = extractSculptedPoints({
    depth, width, height, intrinsics,
    levelQuaternion: q.toArray(),
    lattice: 1,
    latticeCell: 0.1,
    crop: { crop: true, near: 0.5, far: 4.0 },
  });
  for (let i = 0; i < snapped.positions.length; i++) {
    const rem = Math.abs(snapped.positions[i] / 0.1 - Math.round(snapped.positions[i] / 0.1));
    assert.ok(rem < 1e-4, `lattice coordinate ${snapped.positions[i]} not on 0.1m grid`);
  }

  // Push moves points inside the region away from regionCentre, leaving outside points untouched.
  const pushed = extractSculptedPoints({
    depth, width, height, intrinsics,
    push: 0.25,
    regionCentre: [0, 0, -1.5],
    regionHalf: [0.1, 0.1, 0.1],
    regionRound: 0.1,
    regionSoft: 0.05,
    crop: { crop: true, near: 0.5, far: 4.0 },
  });
  // Point 1 (col 2, row 1, z=1.5) sits inside the region; point 2 (z=2.5) sits well outside.
  const d1 = Math.hypot(
    pushed.positions[3] - base.positions[3],
    pushed.positions[4] - base.positions[4],
    pushed.positions[5] - base.positions[5],
  );
  const d2 = Math.hypot(
    pushed.positions[6] - base.positions[6],
    pushed.positions[7] - base.positions[7],
    pushed.positions[8] - base.positions[8],
  );
  assert.ok(d1 > 0.2, `expected pushed point displacement > 0.2m, got ${d1}`);
  assert.ok(d2 < 1e-6, `expected outside point untouched, got ${d2}`);

  // Noise and ripple each move vertices deterministically.
  const noisy = extractSculptedPoints({
    depth, width, height, intrinsics, noise: 0.2, noiseScale: 4, time: 1.25,
    crop: { crop: true, near: 0.5, far: 4.0 },
  });
  assert.ok(Math.abs(noisy.positions[0] - base.positions[0]) > 1e-4);

  const rippled = extractSculptedPoints({
    depth, width, height, intrinsics,
    ripple: 0.15, rippleFreq: 3.5, rippleSpeed: 1, time: 0.4,
    regionCentre: [0, 0, -1.5], regionHalf: [2, 2, 2], regionRound: 0.5, regionSoft: 0.2,
    crop: { crop: true, near: 0.5, far: 4.0 },
  });
  assert.ok(Math.abs(rippled.positions[2] - base.positions[2]) > 1e-4);

  // Empty depth buffer produces 0 points cleanly.
  const empty = extractSculptedPoints({ depth: new Uint16Array(16), width: 4, height: 4 });
  assert.equal(empty.count, 0);
  assert.equal(empty.positions.length, 0);
});

test('encodePly writes valid binary_little_endian PLY 1.0 header and exact float32+uchar vertices', () => {
  const points = {
    count: 3,
    positions: new Float32Array([
      -1.25, 0.5, -2.0,
      0.0, -0.75, -1.5,
      2.125, 1.0, -3.25,
    ]),
    colors: new Uint8Array([
      255, 128, 0,
      10, 200, 40,
      0, 64, 255,
    ]),
  };
  const ply = encodePly(points);
  assert.ok(ply instanceof Uint8Array);

  const marker = Buffer.from('end_header\n', 'ascii');
  const markerIdx = Buffer.from(ply.buffer, ply.byteOffset, ply.byteLength).indexOf(marker);
  assert.ok(markerIdx > 0, 'PLY missing end_header\\n');
  const header = Buffer.from(ply.subarray(0, markerIdx + marker.length)).toString('ascii');
  assert.match(header, /^ply\nformat binary_little_endian 1\.0\n/);
  assert.match(header, /element vertex 3\n/);
  assert.match(header, /property float x\nproperty float y\nproperty float z\n/);
  assert.match(header, /property uchar red\nproperty uchar green\nproperty uchar blue\n/);

  const bodyOff = markerIdx + marker.length;
  assert.equal(ply.byteLength - bodyOff, 3 * 15);

  const dv = new DataView(ply.buffer, ply.byteOffset, ply.byteLength);
  for (let i = 0; i < 3; i++) {
    const off = bodyOff + i * 15;
    assert.ok(near(dv.getFloat32(off, true), points.positions[i * 3], 1e-6));
    assert.ok(near(dv.getFloat32(off + 4, true), points.positions[i * 3 + 1], 1e-6));
    assert.ok(near(dv.getFloat32(off + 8, true), points.positions[i * 3 + 2], 1e-6));
    assert.equal(ply[off + 12], points.colors[i * 3]);
    assert.equal(ply[off + 13], points.colors[i * 3 + 1]);
    assert.equal(ply[off + 14], points.colors[i * 3 + 2]);
  }

  // Empty point cloud still produces a valid 0-vertex PLY.
  const emptyPly = encodePly({ count: 0, positions: new Float32Array(0), colors: new Uint8Array(0) });
  assert.match(Buffer.from(emptyPly).toString('ascii'), /element vertex 0\n[\s\S]*end_header\n$/);
});

test('encodeGlb produces spec-compliant glTF 2.0 binary with aligned JSON+BIN chunks and POINTS data', () => {
  const points = {
    count: 2,
    positions: new Float32Array([-1.5, 0.25, -3.0, 0.75, -0.5, -1.25]),
    colors: new Uint8Array([220, 40, 90, 15, 180, 240]),
  };
  const glb = encodeGlb(points, { name: 'SculptTest' });
  assert.ok(glb instanceof Uint8Array);
  assert.equal(glb.byteLength % 4, 0, 'GLB total length must be 4-byte aligned');

  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'GLB magic must be glTF');
  assert.equal(dv.getUint32(4, true), 2, 'GLB version must be 2');
  assert.equal(dv.getUint32(8, true), glb.byteLength, 'GLB header length must match file size');

  // Chunk 0: JSON
  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  assert.equal(jsonLen % 4, 0, 'JSON chunk length must be 4-byte aligned');
  assert.equal(jsonType, 0x4e4f534a, 'Chunk 0 must be JSON');
  const jsonText = Buffer.from(glb.subarray(20, 20 + jsonLen)).toString('utf8');
  const doc = JSON.parse(jsonText);
  assert.equal(doc.asset.version, '2.0');
  assert.equal(doc.meshes[0].primitives[0].mode, 0, 'primitive mode must be POINTS (0)');
  assert.equal(doc.meshes[0].primitives[0].attributes.POSITION, 0);
  assert.equal(doc.meshes[0].primitives[0].attributes.COLOR_0, 1);
  assert.deepEqual(doc.accessors[0].min, [-1.5, -0.5, -3.0]);
  assert.deepEqual(doc.accessors[0].max, [0.75, 0.25, -1.25]);
  assert.equal(doc.accessors[1].componentType, 5121);
  assert.equal(doc.accessors[1].normalized, true);
  assert.equal(doc.bufferViews[1].byteStride, 4);

  // Chunk 1: BIN
  const binHdr = 20 + jsonLen;
  const binLen = dv.getUint32(binHdr, true);
  const binType = dv.getUint32(binHdr + 4, true);
  assert.equal(binLen % 4, 0, 'BIN chunk length must be 4-byte aligned');
  assert.equal(binType, 0x004e4942, 'Chunk 1 must be BIN');
  assert.equal(binHdr + 8 + binLen, glb.byteLength);

  const binStart = binHdr + 8;
  assert.ok(near(dv.getFloat32(binStart, true), -1.5, 1e-6));
  assert.ok(near(dv.getFloat32(binStart + 12, true), 0.75, 1e-6));
  const colStart = binStart + doc.bufferViews[1].byteOffset;
  assert.deepEqual([...glb.subarray(colStart, colStart + 3)], [220, 40, 90]);
  assert.deepEqual([...glb.subarray(colStart + 4, colStart + 7)], [15, 180, 240]);

  // Empty point cloud produces a valid 2.0 GLB with no 0-count accessors.
  const emptyGlb = encodeGlb({ count: 0, positions: new Float32Array(0), colors: new Uint8Array(0) });
  const edv = new DataView(emptyGlb.buffer);
  assert.equal(edv.getUint32(0, true), 0x46546c67);
  assert.equal(edv.getUint32(8, true), emptyGlb.byteLength);
  const eJson = JSON.parse(Buffer.from(emptyGlb.subarray(20, 20 + edv.getUint32(12, true))).toString('utf8'));
  assert.equal(eJson.accessors, undefined);
});

// ============================================================================
// 3. Self-Contained Interactive Postcard HTML (web/postcard-export.js)
// ============================================================================

test('encodeDepthRle and decodeDepthRle roundtrip losslessly including long zero runs', () => {
  const depth = new Uint16Array(70000);
  depth[0] = 1234;
  // Leave indices 1..66000 as zeros (> 65535 run to exercise split zero runs).
  depth[66001] = 4321;
  depth[69999] = 65535;
  const packed = encodeDepthRle(depth);
  assert.ok(packed.byteLength < 100, `expected strong RLE compression, got ${packed.byteLength} bytes`);
  const unpacked = decodeDepthRle(packed, depth.length);
  assert.deepEqual(unpacked, depth);
});

test('buildPostcardHtml emits a zero-CDN offline HTML5 WebGL2/WebXR viewer that parses cleanly', () => {
  const w = 16;
  const h = 12;
  const d0 = new Uint16Array(w * h);
  const d1 = new Uint16Array(w * h);
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    d0[i] = i % 3 === 0 ? 0 : 1400 + (i % 500);
    d1[i] = i % 3 === 0 ? 0 : 1500 + (i % 500);
    rgb[i * 3] = 200;
    rgb[i * 3 + 1] = 100;
    rgb[i * 3 + 2] = 50;
  }
  const fakeJpeg = encodeBaselineJpeg(rgb, w, h, 75);

  const html = buildPostcardHtml({
    title: 'Test </script><img src=x onerror=alert(1)>',
    frames: [
      { depth: d0, width: w, height: h, colorJpeg: fakeJpeg, stampMs: 1000 },
      { depth: d1, width: w, height: h, rgb, stampMs: 1066 },
    ],
    intrinsics: { fx: 180, fy: 180, cx: 8, cy: 6, width: w, height: h },
    cameraKeys: [
      { t: 0, value: { position: [0, 0.1, 1.6], quaternion: [0, 0, 0, 1], fov: 50 } },
      { t: 2, value: { position: [0.5, 0.2, 1.4], quaternion: [0, 0.1, 0, 0.995], fov: 45 } },
    ],
    look: { pointSize: 8, nearClip: 0.2, farClip: 5, tilt: 5, roll: -3 },
    aspect: 16 / 9,
    downsample: 2,
  });

  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<\/html>\s*$/);

  // Strictly offline: no external <script src> or <link href> or CDN URLs anywhere.
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  assert.doesNotMatch(html, /https?:\/\//i);

  // Title injection is escaped in HTML and in the JSON script block.
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /<title>Test &lt;\/script&gt;&lt;img/);

  // Embedded JSON payload parses cleanly and has expected downsampled dimensions + frames.
  const dataMatch = /<script id="postcard-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch, 'missing #postcard-data JSON script');
  const payload = JSON.parse(dataMatch[1]);
  assert.equal(payload.intrinsics.width, 8);
  assert.equal(payload.intrinsics.height, 6);
  assert.equal(payload.intrinsics.fx, 90);
  assert.equal(payload.frames.length, 2);
  assert.equal(payload.frames[0].cFmt, 'jpeg');
  assert.equal(payload.frames[1].cFmt, 'rgb');
  assert.equal(payload.cameraKeys.length, 2);

  // Inline renderer JS parses with zero syntax errors and includes WebGL2, orbit, gyro, and WebXR.
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1);
  const inlineJs = scriptMatches[0][1];
  assert.doesNotThrow(() => new Function(inlineJs), 'inline postcard script must parse cleanly');
  assert.match(inlineJs, /webgl2/);
  assert.match(inlineJs, /#version 300 es/);
  assert.match(inlineJs, /pointerdown/);
  assert.match(inlineJs, /DeviceOrientationEvent/);
  assert.match(inlineJs, /immersive-vr/);
  assert.match(inlineJs, /XRWebGLLayer/);
});

// ============================================================================
// 4. External Depth Importer -> server/capture.js Roundtrip (tools/import-depth.mjs)
// ============================================================================

test('parsePgm and resampleDepthU16 handle 8-bit, 16-bit, P2 ASCII, inversion, and mirroring', () => {
  // 16-bit big-endian P5 PGM
  const hdr16 = Buffer.from('P5\n# comment\n2 2\n65535\n', 'ascii');
  const pix16 = Buffer.alloc(8);
  pix16.writeUInt16BE(1000, 0);
  pix16.writeUInt16BE(2000, 2);
  pix16.writeUInt16BE(0, 4);
  pix16.writeUInt16BE(3500, 6);
  const p16 = parsePgm(Buffer.concat([hdr16, pix16]));
  assert.equal(p16.width, 2);
  assert.equal(p16.height, 2);
  assert.deepEqual([...p16.depth], [1000, 2000, 0, 3500]);

  // 8-bit P5 PGM with invertDepth (bright = near, dark = far, 0 = no reading)
  const hdr8 = Buffer.from('P5\n2 1\n255\n', 'ascii');
  const p8 = parsePgm(Buffer.concat([hdr8, Buffer.from([255, 0])]), {
    minDepth: 500, maxDepth: 4500, invertDepth: true,
  });
  assert.deepEqual([...p8.depth], [500, 0]);

  // P2 ASCII PGM
  const p2 = parsePgm(Buffer.from('P2\n2 1\n65535\n1200 2400\n', 'ascii'));
  assert.deepEqual([...p2.depth], [1200, 2400]);

  // Resample + mirror
  const mirrored = resampleDepthU16(new Uint16Array([100, 200]), 2, 1, 4, 1, true);
  assert.deepEqual([...mirrored], [200, 200, 100, 100]);

  // Procedural generator produces valid depth and RGB buffers.
  const demo = generateDemoFrame(0.25);
  assert.equal(demo.depth.length, DEPTH_W * DEPTH_H);
  assert.equal(demo.rgb.length, DEPTH_W * DEPTH_H * 3);
});

test('tools/import-depth.mjs --demo produces a format-1 .knct readable by server/capture.js', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'braindance-import-demo-'));
  const outPath = join(dir, 'demo.knct');
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      'tools/import-depth.mjs', outPath, '--demo', '--frames', '4', '--fps', '24', '--quality', '75',
    ]);
    assert.match(stdout, /4 frames at 24fps/);
    assert.ok(existsSync(outPath));

    const cap = await openCapture(outPath);
    try {
      assert.equal(cap.frameCount, 4);
      const helloBuf = await cap.readHello();
      const hello = JSON.parse(helloBuf.toString('utf8'));
      assert.equal(hello.format, CAPTURE_FORMAT);
      assert.equal(hello.width, DEPTH_W);
      assert.equal(hello.height, DEPTH_H);
      assert.equal(hello.color, true);
      assert.ok(hello.fx > 0 && hello.fy > 0);

      // Decode every frame and verify depth grid size, valid JPEG SOI/EOI, and decimation.
      let sawZero = false;
      let sawNonZero = false;
      for (let i = 0; i < cap.frameCount; i++) {
        const payload = await cap.readFrame(i);
        const depthBytes = payload.readUInt32LE(0);
        const colorBytes = payload.readUInt32LE(4);
        assert.equal(depthBytes, DEPTH_W * DEPTH_H * 2);
        assert.ok(colorBytes > 1000, `expected real JPEG payload, got ${colorBytes} bytes`);
        assert.equal(16 + depthBytes + colorBytes, payload.length);
        // JPEG SOI (FFD8) and EOI (FFD9)
        const jpegStart = 16 + depthBytes;
        assert.equal(payload[jpegStart], 0xff);
        assert.equal(payload[jpegStart + 1], 0xd8);
        assert.equal(payload[payload.length - 2], 0xff);
        assert.equal(payload[payload.length - 1], 0xd9);

        const depthView = new Uint16Array(payload.buffer, payload.byteOffset + 16, DEPTH_W * DEPTH_H);
        for (let k = 0; k < depthView.length; k += 17) {
          if (depthView[k] === 0) sawZero = true;
          else sawNonZero = true;
        }
        const dec = decimatePayload(payload, 2);
        assert.equal(dec.readUInt32LE(0), Math.ceil(DEPTH_W / 2) * Math.ceil(DEPTH_H / 2) * 2);
      }
      assert.ok(sawZero && sawNonZero, 'demo frames must contain both geometry and zero no-reading samples');

      const extent = await cloudExtent(cap, hello, 0.3, 5.0);
      assert.ok(extent.samples > 100);
      assert.ok(extent.x[0] < 0 && extent.x[1] > 0);
    } finally {
      forgetCapture(outPath);
    }

    // Overwrite refusal without --force leaves file intact; --force succeeds.
    const beforeSize = (await stat(outPath)).size;
    await assert.rejects(
      execFileAsync(process.execPath, ['tools/import-depth.mjs', outPath, '--demo', '--frames', '2']),
      (err) => err.code === 2 && /refusing to overwrite/i.test(err.stderr),
    );
    assert.equal((await stat(outPath)).size, beforeSize);

    await execFileAsync(process.execPath, [
      'tools/import-depth.mjs', outPath, '--demo', '--frames', '2', '--force',
    ]);
    const cap2 = await openCapture(outPath);
    try {
      assert.equal(cap2.frameCount, 2);
    } finally {
      forgetCapture(outPath);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tools/import-depth.mjs --depth-dir imports PGM, RAW16, JSON + JPEG/PPM color into valid .knct', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'braindance-import-dir-'));
  const depthDir = join(dir, 'depth');
  const colorDir = join(dir, 'color');
  const outPath = join(dir, 'imported.knct');
  try {
    await import('node:fs/promises').then((fs) => Promise.all([
      fs.mkdir(depthDir, { recursive: true }),
      fs.mkdir(colorDir, { recursive: true }),
    ]));

    // Frame 0: 16-bit P5 PGM (64x48 resampled to 512x424) + real JPEG color
    const sw = 64;
    const sh = 48;
    const pgmHdr = Buffer.from(`P5\n${sw} ${sh}\n65535\n`, 'ascii');
    const pgmData = Buffer.alloc(sw * sh * 2);
    for (let i = 0; i < sw * sh; i++) pgmData.writeUInt16BE(1600, i * 2);
    await writeFile(join(depthDir, '000.pgm'), Buffer.concat([pgmHdr, pgmData]));

    const rgbSmall = new Uint8Array(sw * sh * 3).fill(180);
    await writeFile(join(colorDir, '000.jpg'), encodeBaselineJpeg(rgbSmall, sw, sh, 75));

    // Frame 1: headerless little-endian RAW16 (64x48) + P6 PPM color
    const raw16 = Buffer.alloc(sw * sh * 2);
    for (let i = 0; i < sw * sh; i++) raw16.writeUInt16LE(2100, i * 2);
    await writeFile(join(depthDir, '001.raw'), raw16);
    const ppmHdr = Buffer.from(`P6\n${sw} ${sh}\n255\n`, 'ascii');
    await writeFile(join(colorDir, '001.ppm'), Buffer.concat([ppmHdr, Buffer.from(rgbSmall)]));

    // Frame 2: JSON depth array (no matching color file -> auto depth-shaded JPEG)
    const jsonDepth = new Array(sw * sh).fill(2600);
    await writeFile(join(depthDir, '002.json'), JSON.stringify({ width: sw, height: sh, depth: jsonDepth }));

    const res = await importDepth({
      outPath,
      mode: 'dir',
      depthDir,
      colorDir,
      width: sw,
      height: sh,
      fps: 30,
      quality: 75,
    });
    assert.equal(res.frames, 3);
    assert.equal(res.format, CAPTURE_FORMAT);

    const cap = await openCapture(outPath);
    try {
      assert.equal(cap.frameCount, 3);
      const expectedDepths = [1600, 2100, 2600];
      for (let i = 0; i < 3; i++) {
        const payload = await cap.readFrame(i);
        assert.equal(payload.readUInt32LE(0), DEPTH_W * DEPTH_H * 2);
        assert.ok(payload.readUInt32LE(4) > 100);
        // Sample center pixel
        const midIdx = Math.floor(DEPTH_H / 2) * DEPTH_W + Math.floor(DEPTH_W / 2);
        assert.equal(payload.readUInt16LE(16 + midIdx * 2), expectedDepths[i]);
      }
    } finally {
      forgetCapture(outPath);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tools/import-depth.mjs --video refuses cleanly naming ffmpeg when ffmpeg is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'braindance-import-vid-'));
  const outPath = join(dir, 'video.knct');
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [
        'tools/import-depth.mjs', outPath,
        '--video', join(dir, 'color.mp4'),
        '--depth-video', join(dir, 'depth.mp4'),
        '--ffmpeg', 'nonexistent-ffmpeg-binary-xyz',
      ]),
      (err) => err.code === 2 && /ffmpeg/i.test(err.stderr),
    );
    assert.equal(existsSync(outPath), false, 'refused video import must not leave a file behind');
    assert.equal(existsSync(`${outPath}.part`), false, 'refused video import must not leave a .part file');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
