import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { DEPTH_H, DEPTH_W, POINTS, CAPTURE_FORMAT } from '../web/format.js';
import { tiltQuaternion } from '../web/world-tilt.js';
import {
  validateTimeRemap,
  sourceTimeAt,
  timeRemapSpeedAt,
  makeBulletTimeFreeze,
  makeReverseRamp,
} from '../web/time-remap.js';
import {
  GHOST_DEFAULT_OPACITY,
  parseCaptureFrame,
  selectGhostFrameIndex,
  buildEditorPairUrl,
  createGhostGuide,
  createGhostGuideControls,
} from '../web/ghost-guide.js';
import {
  MAX_STATUES,
  SLIT_SCAN_DEFAULT_SLICES,
  SLIT_SCAN_AXES,
  ringSlotForAge,
  computeSlitDelayNorm,
  resolveSlitSample,
  createSlitScanRing,
  snapshotStatueGeometry,
  createTimeSculpture,
  createTimeSculptureControls,
} from '../web/time-sculpture.js';

const approx = (a, b, eps = 1e-6, msg) => {
  assert.ok(Math.abs(a - b) <= eps, msg ?? `expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
};

function makeMockDocument() {
  class MockElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.type = '';
      this.name = '';
      this.checked = false;
      this.disabled = false;
    }

    append(...nodes) {
      for (const n of nodes) {
        n.parentNode = this;
        this.children.push(n);
      }
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this.append(...nodes);
    }

    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }

    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatch(type) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ target: this });
    }

    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      return out;
    }
  }

  return {
    createElement: (tag) => new MockElement(tag),
  };
}

function makeBinaryFrame({ depthValue = 1500, stampMs = 1000, jpeg = null } = {}) {
  const depthBytes = POINTS * 2;
  const colorBytes = jpeg ? jpeg.byteLength : 0;
  const buf = new ArrayBuffer(16 + depthBytes + colorBytes);
  const view = new DataView(buf);
  view.setUint32(0, depthBytes, true);
  view.setUint32(4, colorBytes, true);
  view.setUint32(8, stampMs >>> 0, true);
  view.setUint32(12, Math.floor(stampMs / 4294967296) >>> 0, true);
  const depth = new Uint16Array(buf, 16, POINTS);
  depth.fill(depthValue);
  if (jpeg) new Uint8Array(buf, 16 + depthBytes, colorBytes).set(jpeg);
  return buf;
}

// ---- web/time-remap.js ------------------------------------------------------

test('sourceTimeAt falls back identically to linear clipSourceSecAt when timeRemap is absent or empty', () => {
  const clipAbsent = { sourceStart: 1.25, speed: 1.5 };
  const clipEmpty = { sourceStart: 1.25, speed: 1.5, timeRemap: [] };
  const clipNull = { sourceStart: 1.25, speed: 1.5, timeRemap: null };

  for (const t of [0, 0.4, 2.5, 10]) {
    const expected = 1.25 + t * 1.5;
    assert.equal(sourceTimeAt(clipAbsent, t), expected);
    assert.equal(sourceTimeAt(clipEmpty, t), expected);
    assert.equal(sourceTimeAt(clipNull, t), expected);
    assert.equal(timeRemapSpeedAt(clipAbsent, t), 1.5);
  }
});

test('sourceTimeAt evaluates piecewise eased curves via curve.js easeAt and holds ends', () => {
  const keys = validateTimeRemap([
    { t: 1, sourceSec: 2, easeOut: [[0.2, 0.8]] },
    { t: 3, sourceSec: 6, easeIn: [[0.8, 0.9]] },
  ]);
  const clip = { sourceStart: 0, speed: 1, timeRemap: keys };

  // Holds outer values outside key span.
  assert.equal(sourceTimeAt(clip, 0), 2);
  assert.equal(sourceTimeAt(clip, 1), 2);
  assert.equal(sourceTimeAt(clip, 3), 6);
  assert.equal(sourceTimeAt(clip, 9), 6);
  assert.equal(timeRemapSpeedAt(clip, 0.5), 0);
  assert.equal(timeRemapSpeedAt(clip, 4), 0);

  // Non-linear ease bends midpoint above linear 4.0.
  const mid = sourceTimeAt(clip, 2);
  assert.ok(mid > 4.5 && mid < 6, `expected ease-out curve above midpoint 4.5, got ${mid}`);

  // Single key holds constant everywhere.
  const single = { sourceStart: 0, speed: 1, timeRemap: validateTimeRemap([{ t: 2, sourceSec: 3.5 }]) };
  assert.equal(sourceTimeAt(single, 0), 3.5);
  assert.equal(sourceTimeAt(single, 10), 3.5);
  assert.equal(timeRemapSpeedAt(single, 2), 0);
});

test('makeBulletTimeFreeze creates an exact freeze plateau with smooth C1 entry/exit ramps', () => {
  const keys = makeBulletTimeFreeze({
    atSec: 2,
    freezeSec: 3,
    rampSec: 0.5,
    sourceAtFreeze: 4,
    speed: 1,
    duration: 8,
  });
  const clip = { sourceStart: 0, speed: 1, timeRemap: keys };

  // Exact plateau across [2, 5].
  for (const t of [2, 2.01, 3.5, 4.99, 5]) {
    approx(sourceTimeAt(clip, t), 4, 1e-12, `plateau broken at t=${t}`);
  }
  approx(timeRemapSpeedAt(clip, 3.5), 0, 1e-9);

  // Linear approach and exit match base speed 1.0.
  approx(timeRemapSpeedAt(clip, 0.5), 1, 1e-5);
  approx(timeRemapSpeedAt(clip, 7.0), 1, 1e-5);

  // Decelerates smoothly into plateau and accelerates smoothly out.
  const sPre = timeRemapSpeedAt(clip, 1.75);
  const sNearFreeze = timeRemapSpeedAt(clip, 1.98);
  assert.ok(sPre > 0 && sPre < 1, `expected decelerating speed in (0,1), got ${sPre}`);
  assert.ok(sNearFreeze < sPre, `expected speed to decrease toward freeze: ${sNearFreeze} vs ${sPre}`);

  const sJustOut = timeRemapSpeedAt(clip, 5.02);
  const sMidOut = timeRemapSpeedAt(clip, 5.25);
  assert.ok(sJustOut > 0 && sJustOut < sMidOut && sMidOut < 1);

  // Hard freeze with rampSec=0 and freeze reaching clip start/end.
  const hard = makeBulletTimeFreeze({
    atSec: 0,
    freezeSec: 2,
    rampSec: 0,
    sourceAtFreeze: 1.5,
    speed: 1,
    duration: 2,
  });
  assert.equal(hard.length, 2);
  assert.equal(sourceTimeAt({ sourceStart: 0, speed: 1, timeRemap: hard }, 1), 1.5);
});

test('makeReverseRamp produces strictly negative source-time slope across all ramp regimes', () => {
  // 1. Eased ramp-in + cruise + ramp-out
  const ramped = makeReverseRamp({ startSec: 1, duration: 4, sourceStart: 6, sourceEnd: 2, rampSec: 0.5 });
  const clipRamped = { sourceStart: 0, speed: 1, timeRemap: ramped };
  approx(sourceTimeAt(clipRamped, 1), 6, 1e-9);
  approx(sourceTimeAt(clipRamped, 5), 2, 1e-9);
  let prev = sourceTimeAt(clipRamped, 1);
  for (let i = 1; i <= 40; i++) {
    const t = 1 + (4 * i) / 40;
    const cur = sourceTimeAt(clipRamped, t);
    assert.ok(cur < prev, `expected strictly decreasing source time at t=${t}: ${cur} < ${prev}`);
    prev = cur;
  }
  assert.ok(timeRemapSpeedAt(clipRamped, 3) < -1, 'cruise reverse speed exceeds average to compensate for ramps');

  // 2. Linear reverse (rampSec = 0)
  const linear = makeReverseRamp({ startSec: 0, duration: 2, sourceStart: 4, sourceEnd: 0, rampSec: 0 });
  const clipLin = { sourceStart: 0, speed: 1, timeRemap: linear };
  approx(sourceTimeAt(clipLin, 1), 2, 1e-9);
  approx(timeRemapSpeedAt(clipLin, 1), -2, 1e-6);

  // 3. Pure S-curve reverse (2 * rampSec >= duration)
  const sCurve = makeReverseRamp({ startSec: 0, duration: 1, sourceStart: 3, sourceEnd: 1, rampSec: 0.8 });
  const clipS = { sourceStart: 0, speed: 1, timeRemap: sCurve };
  approx(sourceTimeAt(clipS, 0), 3, 1e-9);
  approx(sourceTimeAt(clipS, 0.5), 2, 1e-9);
  approx(sourceTimeAt(clipS, 1), 1, 1e-9);
  assert.ok(timeRemapSpeedAt(clipS, 0.5) < -2);
});

test('validateTimeRemap refuses malformed inputs and deep-clones handles', () => {
  assert.throws(() => validateTimeRemap(null), /array/);
  assert.throws(() => validateTimeRemap('bad'), /array/);
  assert.throws(() => validateTimeRemap([null]), /object/);
  assert.throws(() => validateTimeRemap([{ t: -1, sourceSec: 0 }]), /invalid program time/);
  assert.throws(() => validateTimeRemap([{ t: NaN, sourceSec: 0 }]), /invalid program time/);
  assert.throws(() => validateTimeRemap([{ t: 0, sourceSec: -0.1 }]), /invalid sourceSec/);
  assert.throws(() => validateTimeRemap([{ t: 0, sourceSec: 5 }], { sourceDurationSec: 4 }), /past take length/);
  assert.throws(() => validateTimeRemap([{ t: 2, sourceSec: 1 }, { t: 2, sourceSec: 2 }]), /strictly ascending/);
  assert.throws(() => validateTimeRemap([{ t: 2, sourceSec: 1 }, { t: 1, sourceSec: 2 }]), /strictly ascending/);
  assert.throws(() => validateTimeRemap([{ t: 0, sourceSec: 0, easeOut: [] }]), /expected 1 to/);
  assert.throws(() => validateTimeRemap([{ t: 0, sourceSec: 0, easeOut: [[1.2, 0.5]] }]), /outside the segment/);
  assert.throws(() => validateTimeRemap([{ t: 0, sourceSec: 0, easeOut: [[0.5, 1.5]] }]), /outside the \[0, 1\]/);
  // Folded Bezier timing segment
  assert.throws(() => validateTimeRemap([
    { t: 0, sourceSec: 0, easeOut: [[0.9, 0]] },
    { t: 1, sourceSec: 1, easeIn: [[0.05, 0.5], [0.1, 1]] },
  ]), /folds/);

  // Deep copy prevents external mutation from corrupting validated keys.
  const handle = [[0.3, 0.7]];
  const validated = validateTimeRemap([{ t: 0, sourceSec: 1, easeOut: handle }]);
  handle[0][0] = 0.99;
  assert.equal(validated[0].easeOut[0][0], 0.3);

  // Refusals in generators
  assert.throws(() => makeBulletTimeFreeze({ atSec: 1, freezeSec: 0, duration: 5 }), /freezeSec/);
  assert.throws(() => makeBulletTimeFreeze({ atSec: 3, freezeSec: 3, duration: 5 }), /duration/);
  assert.throws(() => makeReverseRamp({ duration: 2, sourceStart: 1, sourceEnd: 2 }), /sourceStart/);
  assert.throws(() => makeReverseRamp({ duration: 0, sourceStart: 2, sourceEnd: 1 }), /duration/);
});

// ---- web/ghost-guide.js -----------------------------------------------------

test('parseCaptureFrame, selectGhostFrameIndex and buildEditorPairUrl behave deterministically', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xaa, 0xff, 0xd9]);
  const raw = makeBinaryFrame({ depthValue: 1850, stampMs: 5000000123, jpeg });
  const parsed = parseCaptureFrame(raw);
  assert.equal(parsed.depth.length, POINTS);
  assert.equal(parsed.depth[0], 1850);
  assert.equal(parsed.depth[POINTS - 1], 1850);
  assert.equal(parsed.stampMs, 5000000123);
  assert.deepEqual([...parsed.jpeg], [...jpeg]);

  // Depth-only frame
  const depthOnly = parseCaptureFrame(makeBinaryFrame({ depthValue: 900, jpeg: null }));
  assert.equal(depthOnly.jpeg, null);
  assert.equal(depthOnly.depth[42], 900);

  // Malformed binary payloads refused
  assert.throws(() => parseCaptureFrame(new ArrayBuffer(8)), /too short/);
  const badDepth = new ArrayBuffer(32);
  new DataView(badDepth).setUint32(0, 12, true);
  assert.throws(() => parseCaptureFrame(badDepth), /depth bytes/);

  // Frame index selection (loop vs clamp)
  const times = [0, 0.5, 1.0, 1.5, 2.0];
  assert.equal(selectGhostFrameIndex([], 0.5), -1);
  assert.equal(selectGhostFrameIndex([0], 5), 0);
  assert.equal(selectGhostFrameIndex(times, -1), 0);
  assert.equal(selectGhostFrameIndex(times, 1.1, true), 2);
  assert.equal(selectGhostFrameIndex(times, 2.6, true), 1); // 2.6 % 2.0 = 0.6 -> frame 1
  assert.equal(selectGhostFrameIndex(times, 2.6, false), 4); // clamped to end

  // Editor pair URL
  assert.equal(buildEditorPairUrl('take a', 'take/b'), '/edit?new=take%20a,take%2Fb');
  assert.throws(() => buildEditorPairUrl('', 'take-2'), /ghost take id/);
  assert.throws(() => buildEditorPairUrl('take-1', ''), /recorded take id/);
});

test('createGhostGuide loads takes, matches room levelling, syncs with record, and stays excluded from /program', async () => {
  const hash = 'sha256:' + 'a'.repeat(64);
  const closedBitmaps = [];
  const scene = new THREE.Scene();

  const mockFetch = async (url) => {
    if (url === '/library/takes') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          takes: [
            { id: 'take-1', hash, frames: 3, durationSec: 2, openable: true, recording: false },
            { id: 'live-rec', hash: null, frames: 10, durationSec: 1, openable: false, recording: true },
          ],
        }),
      };
    }
    if (url.endsWith('/hello')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ format: CAPTURE_FORMAT, fx: 365, fy: 366, cx: 255, cy: 211, width: DEPTH_W, height: DEPTH_H }),
      };
    }
    if (url.endsWith('/index')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ hash, frames: { stampMs: [1000, 2000, 3000] } }),
      };
    }
    const m = /\/frame\/(\d+)$/.exec(url);
    if (m) {
      const idx = Number(m[1]);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => makeBinaryFrame({
          depthValue: 1000 + idx * 500,
          stampMs: 1000 + idx * 1000,
          jpeg: new Uint8Array([0xff, 0xd8, idx, 0xff, 0xd9]),
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
  };

  const guide = createGhostGuide({
    scene,
    fetchFn: mockFetch,
    decodeJpeg: async (bytes) => ({
      tag: bytes[2],
      close() { closedBitmaps.push(bytes[2]); },
    }),
  });

  assert.equal(guide.isGuideOnly, true);
  assert.equal(guide.group.userData.excludeFromProgram, true);
  assert.equal(guide.group.visible, false);
  assert.equal(guide.getState().opacity, GHOST_DEFAULT_OPACITY);

  const takes = await guide.listTakes();
  assert.equal(takes.length, 1);
  assert.equal(takes[0].id, 'take-1');

  const loaded = await guide.loadTake(takes[0]);
  assert.equal(loaded.frames, 3);
  assert.equal(guide.group.visible, true);
  assert.equal(guide.getState().frameIndex, 0);

  // Levelling quaternion matches `tiltQuaternion` identically.
  guide.setLevelling(14, -7);
  const expectedQ = tiltQuaternion(14, -7, new THREE.Quaternion());
  approx(guide.group.quaternion.x, expectedQ.x);
  approx(guide.group.quaternion.y, expectedQ.y);
  approx(guide.group.quaternion.z, expectedQ.z);
  approx(guide.group.quaternion.w, expectedQ.w);

  // Program output exclusion hides and restores guide cleanly.
  guide.setProgramOutputActive(true);
  assert.equal(guide.group.visible, false);
  guide.setProgramOutputActive(false);
  assert.equal(guide.group.visible, true);

  // Sync with record start/stop drives playback and records new take id.
  guide.onRecordStart(10);
  assert.equal(guide.getState().playing, true);
  guide.update(11.1);
  // Allow async prefetch/fetch microtasks to settle.
  await new Promise((r) => setTimeout(r, 10));
  const tick = guide.update(11.2);
  assert.equal(tick.frameIndex, 1);
  guide.onRecordStop('take-2');
  assert.equal(guide.getState().playing, false);
  assert.equal(guide.getState().lastRecordedTakeId, 'take-2');

  // Controls UI check (plain labels, no emojis, open-both URL)
  const doc = makeMockDocument();
  let openedUrl = null;
  const controls = createGhostGuideControls({
    guide,
    doc,
    onOpenEditor: (url) => { openedUrl = url; },
  });
  await controls.refreshTakes();
  const buttons = controls.element.findAll((el) => el.tagName === 'BUTTON');
  const openBtn = buttons.find((b) => b.textContent === 'Open both in Editor');
  assert.ok(openBtn);
  assert.equal(openBtn.disabled, false);
  openBtn.dispatch('click');
  assert.equal(openedUrl, '/edit?new=take-1,take-2');
  controls.dispose();

  guide.dispose();
  assert.ok(closedBitmaps.length >= 1, 'disposing ghost guide closes decoded bitmaps');
  assert.equal(scene.children.includes(guide.group), false);
});

// ---- web/time-sculpture.js --------------------------------------------------

test('slit-scan ring buffer wraps cleanly and maps ages to exact slots', () => {
  assert.equal(ringSlotForAge(0, 0, 16, 0), -1);
  assert.equal(SLIT_SCAN_DEFAULT_SLICES, 16);
  assert.equal(Object.isFrozen(SLIT_SCAN_AXES), true);
  assert.deepEqual(Array.from(SLIT_SCAN_AXES), ['x', 'y', 'z', 'radial']);

  const ring = createSlitScanRing({ capacity: 4, width: 4, height: 2 });
  assert.equal(ring.getState().count, 0);
  assert.equal(ring.slotForAge(0), -1);

  for (let frame = 1; frame <= 6; frame++) {
    const depth = new Uint16Array(8).fill(frame * 100);
    const rgba = new Uint8Array(32).fill(frame * 10);
    ring.push(depth, rgba);
  }

  const st = ring.getState();
  assert.equal(st.count, 4);
  assert.equal(st.head, 1); // frames 1..6 wrote slots 0,1,2,3,0,1
  // Age 0 = frame 6 (slot 1), age 1 = frame 5 (slot 0), age 2 = frame 4 (slot 3), age 3 = frame 3 (slot 2)
  assert.equal(ring.sliceDepth(ring.slotForAge(0))[0], 600);
  assert.equal(ring.sliceDepth(ring.slotForAge(1))[0], 500);
  assert.equal(ring.sliceDepth(ring.slotForAge(2))[0], 400);
  assert.equal(ring.sliceDepth(ring.slotForAge(3))[0], 300);
  assert.equal(ring.sliceColor(ring.slotForAge(0))[0], 60);
  assert.equal(ring.hasAnyColor(), true);

  // Oversized age clamps to oldest populated slice.
  assert.equal(ring.slotForAge(99), ring.slotForAge(3));

  ring.clear();
  assert.equal(ring.getState().count, 0);
  assert.equal(ring.hasAnyColor(), false);

  assert.throws(() => ring.push(new Uint16Array(3)), /Uint16Array of 8/);
  assert.throws(() => createSlitScanRing({ capacity: 1 }), /2\.\.64/);
});

test('computeSlitDelayNorm and resolveSlitSample compute exact delays across X, Y, Z and radial axes', () => {
  const centre = { x: 0.5, y: -0.2, z: -2.0 };
  const spread = 2.0;

  // X axis: centre - 1 => 0, centre => 0.5, centre + 1 => 1
  approx(computeSlitDelayNorm({ x: -0.5, y: 0, z: -2 }, 'x', centre, spread), 0);
  approx(computeSlitDelayNorm({ x: 0.5, y: 0, z: -2 }, 'x', centre, spread), 0.5);
  approx(computeSlitDelayNorm({ x: 1.5, y: 0, z: -2 }, 'x', centre, spread), 1);
  approx(computeSlitDelayNorm({ x: 5.0, y: 0, z: -2 }, 'x', centre, spread), 1);

  // Y axis
  approx(computeSlitDelayNorm({ x: 0, y: -1.2, z: -2 }, 'y', centre, spread), 0);
  approx(computeSlitDelayNorm({ x: 0, y: -0.2, z: -2 }, 'y', centre, spread), 0.5);
  approx(computeSlitDelayNorm({ x: 0, y: 0.8, z: -2 }, 'y', centre, spread), 1);

  // Z axis
  approx(computeSlitDelayNorm({ x: 0, y: 0, z: -3.0 }, 'z', centre, spread), 0);
  approx(computeSlitDelayNorm({ x: 0, y: 0, z: -2.0 }, 'z', centre, spread), 0.5);
  approx(computeSlitDelayNorm({ x: 0, y: 0, z: -1.0 }, 'z', centre, spread), 1);

  // Radial axis: 0 at centre, 0.5 at radius=1.0, 1.0 at radius>=2.0
  approx(computeSlitDelayNorm(centre, 'radial', centre, spread), 0);
  approx(computeSlitDelayNorm({ x: 1.5, y: -0.2, z: -2.0 }, 'radial', centre, spread), 0.5);
  approx(computeSlitDelayNorm({ x: 0.5, y: 1.8, z: -2.0 }, 'radial', centre, spread), 1);

  assert.throws(() => computeSlitDelayNorm(centre, 'diagonal', centre, spread), /unknown slit-scan axis/);

  // Fractional slot resolution across wrapped ring buffer (head=2, count=16, capacity=16)
  const sample = resolveSlitSample(
    { x: 0.5, y: -0.2, z: -2.0 },
    { axis: 'x', regionCentre: centre, spread: 2.0, delayDepth: 1.0, head: 2, count: 16, capacity: 16 },
  );
  // norm=0.5, maxAge=15 => delayFrames=7.5 => age0=7 (slot (2-7+16)=11), age1=8 (slot 10), frac=0.5
  approx(sample.delayFrames, 7.5);
  assert.equal(sample.slot0, 11);
  assert.equal(sample.slot1, 10);
  approx(sample.frac, 0.5);
});

test('snapshotStatueGeometry applies crop before levelling, preserves colours, and handles empty frames', () => {
  const width = 4;
  const height = 4;
  const intrinsics = { fx: 100, fy: 100, cx: 2, cy: 2 };
  const depth = new Uint16Array(width * height);
  const rgba = new Uint8Array(width * height * 4);

  // Pixel (2, 2) -> near optical axis, z=2.0m -> inside crop
  const inIdx = 2 * width + 2;
  depth[inIdx] = 2000;
  rgba[inIdx * 4] = 255;
  rgba[inIdx * 4 + 1] = 128;
  rgba[inIdx * 4 + 2] = 0;
  rgba[inIdx * 4 + 3] = 255;

  // Pixel (0, 0) -> z=5.0m -> outside far=3.0 crop
  depth[0] = 5000;

  const snap = snapshotStatueGeometry({
    depth,
    rgba,
    width,
    height,
    intrinsics,
    crop: { crop: true, near: 0.5, far: 3.0, left: -2, right: 2, bottom: -2, top: 2 },
    tilt: 20,
    roll: -10,
  });

  assert.equal(snap.count, 1);
  assert.equal(snap.positions.length, 3);
  approx(snap.colors[0], 1, 1e-4);
  approx(snap.colors[1], 128 / 255, 1e-4);
  approx(snap.colors[2], 0, 1e-4);

  // Position must match sensor unprojection rotated by tiltQuaternion(20, -10).
  const expected = new THREE.Vector3(
    -(2 + 0.5 - 2) / 100 * 2.0,
    -(2 + 0.5 - 2) / 100 * 2.0,
    -2.0,
  ).applyQuaternion(tiltQuaternion(20, -10, new THREE.Quaternion()));
  approx(snap.positions[0], expected.x, 1e-5);
  approx(snap.positions[1], expected.y, 1e-5);
  approx(snap.positions[2], expected.z, 1e-5);

  // Empty depth frame returns 0 points and null bounds.
  const empty = snapshotStatueGeometry({ depth: new Uint16Array(width * height), width, height, intrinsics });
  assert.equal(empty.count, 0);
  assert.equal(empty.bounds, null);
});

test('createTimeSculpture enforces 8-statue limit, manages visibility/removal, and drives GLSL3 RawShaderMaterial slit-scan', () => {
  const scene = new THREE.Scene();
  const width = 4;
  const height = 4;
  const intrinsics = { fx: 100, fy: 100, cx: 2, cy: 2 };
  const depth = new Uint16Array(width * height).fill(1500);

  const sculpture = createTimeSculpture({ scene, slices: 8, width, height });
  assert.ok(sculpture.slitMaterial instanceof THREE.RawShaderMaterial);
  assert.equal(sculpture.slitMaterial.glslVersion, THREE.GLSL3);

  // Drop up to MAX_STATUES (8) statues.
  const ids = [];
  for (let i = 0; i < MAX_STATUES; i++) {
    const rec = sculpture.dropStatue({ depth, intrinsics });
    ids.push(rec.id);
  }
  assert.equal(sculpture.listStatues().length, MAX_STATUES);
  assert.throws(() => sculpture.dropStatue({ depth, intrinsics }), /statue limit reached/);

  // Toggle visibility & remove one statue to free a slot.
  assert.equal(sculpture.setStatueVisible(ids[0], false), true);
  assert.equal(sculpture.listStatues()[0].visible, false);
  assert.equal(sculpture.removeStatue(ids[0]), true);
  assert.equal(sculpture.listStatues().length, MAX_STATUES - 1);

  // Refuses empty frame statue drop.
  assert.throws(() => sculpture.dropStatue({ depth: new Uint16Array(width * height), intrinsics }), /no visible points/);

  // Slit-scan push + controls
  sculpture.setSlitScanEnabled(true);
  sculpture.setSlitScanAxis('radial');
  sculpture.setSlitScanSpread(2.4);
  sculpture.setSlitScanDelay(0.75);
  sculpture.setRegionCentre(0.1, 0.2, -1.8);
  sculpture.pushSlitScanFrame({ depth, intrinsics, tilt: 5, roll: 2 });

  const state = sculpture.getState();
  assert.equal(state.slitScan.enabled, true);
  assert.equal(state.slitScan.visible, true);
  assert.equal(state.slitScan.axis, 'radial');
  approx(state.slitScan.spread, 2.4);
  approx(state.slitScan.delayDepth, 0.75);
  assert.equal(state.slitScan.sliceCount, 1);

  // UI helper drives sculpture cleanly with plain labels.
  const doc = makeMockDocument();
  const ui = createTimeSculptureControls({
    sculpture,
    doc,
    getCurrentFrame: () => ({ depth, intrinsics }),
  });
  const dropBtn = ui.element.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Drop statue')[0];
  assert.ok(dropBtn);
  assert.equal(dropBtn.disabled, false);
  dropBtn.dispatch('click');
  assert.equal(sculpture.listStatues().length, MAX_STATUES);
  assert.equal(dropBtn.disabled, true);

  const clearBtn = ui.element.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Clear statues')[0];
  clearBtn.dispatch('click');
  assert.equal(sculpture.listStatues().length, 0);

  ui.dispose();
  sculpture.dispose();
  assert.equal(scene.children.includes(sculpture.group), false);
});
