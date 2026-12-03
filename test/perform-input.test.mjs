// Unit tests for Axis 1 (Playable Instruments & Tactile Performance):
// gamepad flight & RDP camera-pass simplification, remote gyro relay + receiver,
// WebMIDI Learn + 100 Hz deterministic CC curves, depth-peak telekinesis tracking,
// and the performance controls panel.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

import {
  GAMEPAD_DEADZONE,
  GAMEPAD_SPEED_TIERS,
  CAMERA_FOV_MIN,
  CAMERA_FOV_MAX,
  PASS_DEFAULTS,
  applyDeadzone,
  readGamepadInput,
  createGamepadController,
  quaternionAngleDeg,
  simplifyCameraPass,
  createCameraPassRecorder,
  orientationToQuaternion,
  createRemotePoseReceiver,
} from '../web/perform-camera.js';

import {
  MAX_POSE_BODY_BYTES,
  POSE_COMMANDS,
  validatePosePayload,
  createPerformRelay,
} from '../server/perform-relay.js';

import {
  MIDI_CURVE_RATE,
  MIDI_CURVE_VERSION,
  MIDI_MAX_DURATION_SEC,
  parseMidiMessage,
  bindingKey,
  mapCcToParam,
  buildMidiCurve,
  midiCurveAt,
  serializeMidiCurves,
  deserializeMidiCurves,
  createMidiCurveRecorder,
  createMidiManager,
} from '../web/midi-perform.js';

import { signalAt } from '../web/audio-source.js';
import { unprojectPixel } from '../web/crop-box.js';

import {
  TELEKINESIS_DEFAULTS,
  trackDepthPeak,
  mapPeakToParams,
  createTelekinesisTracker,
} from '../web/telekinesis.js';

import { createPerformPanel } from '../web/perform-panel.js';

const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;

// ---- 1. Gamepad flight, RDP camera pass simplification & remote pose receiver ----

test('applyDeadzone zeroes inside deadzone and rescales smoothly outside it', () => {
  assert.equal(applyDeadzone(0, GAMEPAD_DEADZONE), 0);
  assert.equal(applyDeadzone(0.1, GAMEPAD_DEADZONE), 0);
  assert.equal(applyDeadzone(-0.12, GAMEPAD_DEADZONE), 0);
  assert.equal(applyDeadzone(NaN, GAMEPAD_DEADZONE), 0);
  assert.equal(applyDeadzone(Infinity, GAMEPAD_DEADZONE), 0);
  assert.ok(near(applyDeadzone(1, 0.2), 1, 1e-9));
  assert.ok(near(applyDeadzone(-1, 0.2), -1, 1e-9));
  assert.ok(near(applyDeadzone(0.6, 0.2), 0.5, 1e-9));
  assert.ok(near(applyDeadzone(-0.6, 0.2), -0.5, 1e-9));
});

test('readGamepadInput maps sticks, triggers (climb vs zoom), dpad and bumpers', () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  buttons[4] = { pressed: true, value: 1 }; // LB
  buttons[5] = { pressed: true, value: 1 }; // RB
  buttons[6] = { pressed: false, value: 0.2 }; // LT
  buttons[7] = { pressed: true, value: 0.8 }; // RT
  const pad = { axes: [0.5, -1, 0.25, -0.5], buttons };

  const climbMode = readGamepadInput(pad, { deadzone: 0.1, triggerMode: 'climb' });
  assert.ok(climbMode.strafe > 0);
  assert.ok(climbMode.forward > 0.99);
  assert.ok(climbMode.yaw > 0);
  assert.ok(climbMode.pitch < 0);
  assert.ok(climbMode.climb > 0.5);
  assert.equal(climbMode.zoom, 0);
  assert.equal(climbMode.lb, true);
  assert.equal(climbMode.rb, true);

  const zoomMode = readGamepadInput(pad, { deadzone: 0.1, triggerMode: 'zoom' });
  assert.equal(zoomMode.climb, 0);
  assert.ok(zoomMode.zoom > 0.5);
});

test('createGamepadController flies camera smoothly, cycles speed tiers, debounces RB, and clamps FOV', () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const pad = { id: 'Test Pad', index: 0, connected: true, axes: [0, -1, 0, 0], buttons };
  let activePads = [pad];

  const ctrl = createGamepadController({
    getGamepads: () => activePads,
    smoothingSec: 0,
    flySpeed: 2,
    zoomSpeedDeg: 100,
  });

  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 60);
  cam.position.set(0, 0, 2);
  const target = new THREE.Vector3(0, 0, 0);
  cam.lookAt(target);
  const up = new THREE.Vector3(0, 1, 0);

  assert.equal(ctrl.status().connected, true);
  assert.equal(ctrl.status().speedMultiplier, GAMEPAD_SPEED_TIERS[1]);

  // Forward stick moves down -Z along camera forward axis.
  const step1 = ctrl.step(cam, target, up, 0.1);
  assert.equal(step1.moved, true);
  assert.ok(near(cam.position.z, 1.8, 1e-6), `expected z=1.8, got ${cam.position.z}`);
  assert.ok(near(target.z, -0.2, 1e-6));

  // LB cycles speed tier on rising edge only; RB fires togglePlay on rising edge only.
  buttons[4] = { pressed: true, value: 1 };
  buttons[5] = { pressed: true, value: 1 };
  const step2 = ctrl.step(cam, target, up, 0.05);
  assert.equal(step2.actions.cycleSpeed, true);
  assert.equal(step2.actions.togglePlay, true);
  assert.equal(step2.speedMultiplier, GAMEPAD_SPEED_TIERS[2]);

  const step3 = ctrl.step(cam, target, up, 0.05);
  assert.equal(step3.actions.cycleSpeed, false);
  assert.equal(step3.actions.togglePlay, false);

  // Trigger zoom mode clamps FOV cleanly to [CAMERA_FOV_MIN, CAMERA_FOV_MAX].
  ctrl.setTriggerMode('zoom');
  pad.axes = [0, 0, 0, 0];
  buttons[7] = { pressed: true, value: 1 }; // zoom in (decrease fov)
  for (let i = 0; i < 20; i++) ctrl.step(cam, target, up, 0.1);
  assert.equal(cam.fov, CAMERA_FOV_MIN);

  buttons[7] = { pressed: false, value: 0 };
  buttons[6] = { pressed: true, value: 1 }; // zoom out (increase fov)
  for (let i = 0; i < 30; i++) ctrl.step(cam, target, up, 0.1);
  assert.equal(cam.fov, CAMERA_FOV_MAX);

  // Disconnecting pad resets state cleanly.
  activePads = [];
  const stepOff = ctrl.step(cam, target, up, 0.05);
  assert.equal(stepOff.active, false);
  assert.equal(stepOff.moved, false);
});

test('simplifyCameraPass collapses collinear constant-speed trajectories to 2 keyframes', () => {
  const samples = [];
  const q = new THREE.Quaternion();
  for (let i = 0; i <= 50; i++) {
    const t = i * 0.1;
    samples.push({
      t,
      value: {
        position: [t * 0.5, 0.2, -2 + t * 0.1],
        quaternion: q.toArray(),
        fov: 50,
      },
    });
  }
  const keys = simplifyCameraPass(samples, PASS_DEFAULTS);
  assert.equal(keys.length, 2);
  assert.equal(keys[0].t, 0);
  assert.equal(keys[1].t, 5);
  assert.ok(Array.isArray(keys[0].easeOut) && Array.isArray(keys[0].easeIn));
});

test('simplifyCameraPass preserves spatial corners, rotational turns, FOV knees and quaternion hemispheres', () => {
  // 1. Sharp spatial corner at t=2s.
  const cornerSamples = [];
  for (let i = 0; i <= 40; i++) {
    const t = i * 0.1;
    const x = t <= 2 ? t : 2;
    const y = t <= 2 ? 0 : (t - 2);
    cornerSamples.push({ t, value: { position: [x, y, 0], quaternion: [0, 0, 0, 1], fov: 50 } });
  }
  const cornerKeys = simplifyCameraPass(cornerSamples, { posTolerance: 0.02 });
  assert.equal(cornerKeys.length, 3);
  assert.ok(near(cornerKeys[1].t, 2, 1e-6));
  assert.ok(near(cornerKeys[1].value.position[0], 2, 1e-6));
  assert.ok(near(cornerKeys[1].value.position[1], 0, 1e-6));

  // 2. Pure rotation turn at t=1s (stationary position, stationary fov).
  const rotSamples = [];
  const axis = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i <= 20; i++) {
    const t = i * 0.1;
    const deg = t <= 1 ? 0 : (t - 1) * 60;
    const q = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg));
    // Intentionally flip quaternion sign on odd samples to verify hemisphere alignment.
    const arr = q.toArray().map((c) => (i % 2 === 1 ? -c : c));
    rotSamples.push({ t, value: { position: [0, 0, 0], quaternion: arr, fov: 50 } });
  }
  const rotKeys = simplifyCameraPass(rotSamples, { rotToleranceDeg: 1.0 });
  assert.equal(rotKeys.length, 3);
  assert.ok(near(rotKeys[1].t, 1, 1e-6));
  for (let i = 1; i < rotKeys.length; i++) {
    const a = rotKeys[i - 1].value.quaternion;
    const b = rotKeys[i].value.quaternion;
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    assert.ok(dot >= 0, `expected non-negative dot between adjacent keys, got ${dot}`);
  }
  assert.ok(near(quaternionAngleDeg(rotKeys[0].value.quaternion, rotKeys[2].value.quaternion), 60, 1e-3));

  // 3. Pure FOV knee at t=1s.
  const fovSamples = [];
  for (let i = 0; i <= 20; i++) {
    const t = i * 0.1;
    const fov = t <= 1 ? 50 : 50 - (t - 1) * 20;
    fovSamples.push({ t, value: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], fov } });
  }
  const fovKeys = simplifyCameraPass(fovSamples, { fovToleranceDeg: 0.5 });
  assert.equal(fovKeys.length, 3);
  assert.ok(near(fovKeys[1].t, 1, 1e-6));

  // 4. Edge cases: empty & single sample.
  assert.deepEqual(simplifyCameraPass([]), []);
  const single = simplifyCameraPass([{ t: 0.5, value: { position: [1, 2, 3], quaternion: [0, 0, 0, 2], fov: 40 } }]);
  assert.equal(single.length, 1);
  assert.ok(near(Math.hypot(...single[0].value.quaternion), 1, 1e-9));
});

test('createCameraPassRecorder captures PerspectiveCamera poses and simplifies on stop', () => {
  const rec = createCameraPassRecorder({ minIntervalSec: 0.05, posTolerance: 0.02 });
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 60);
  rec.start();
  assert.equal(rec.isRecording(), true);

  for (let i = 0; i <= 20; i++) {
    const t = i * 0.05;
    cam.position.set(t, 0, -2);
    rec.sample(t, cam);
  }
  // Sub-interval duplicate is skipped.
  assert.equal(rec.sample(1.01, cam), false);
  assert.equal(rec.sampleCount(), 21);

  const keys = rec.stop();
  assert.equal(rec.isRecording(), false);
  assert.equal(keys.length, 2);
  assert.ok(near(keys[0].value.position[0], 0));
  assert.ok(near(keys[1].value.position[0], 1));
  assert.equal(keys[0].value.fov, 50);
});

test('orientationToQuaternion and createRemotePoseReceiver apply remote poses smoothly and fire commands once', () => {
  const q = orientationToQuaternion(45, 90, 0, 0);
  assert.ok(near(q.length(), 1, 1e-9));
  const qNaN = orientationToQuaternion(NaN, NaN, NaN, NaN);
  assert.ok(near(qNaN.length(), 1, 1e-9));

  const commands = [];
  const receiver = createRemotePoseReceiver({
    smoothingSec: 0,
    onCommand: (cmd) => commands.push(cmd),
  });

  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 60);
  cam.position.set(0, 0, 2);
  const target = new THREE.Vector3(0, 0, 0);

  receiver.ingest({
    seq: 1,
    position: [1, 0.5, 3],
    quaternion: [0, 0, 0, 1],
    fov: 35,
    command: 'record',
    commandSeq: 1,
  });
  // Re-ingesting the same commandSeq must not double-fire.
  receiver.ingest({
    seq: 2,
    position: [1, 0.5, 3],
    quaternion: [0, 0, 0, 1],
    fov: 35,
    command: 'record',
    commandSeq: 1,
  });
  assert.deepEqual(commands, ['record']);

  const moved = receiver.apply(cam, target, 0.016);
  assert.equal(moved, true);
  assert.ok(near(cam.position.x, 1, 1e-6));
  assert.ok(near(cam.position.y, 0.5, 1e-6));
  assert.ok(near(cam.position.z, 3, 1e-6));
  assert.ok(near(cam.fov, 35, 1e-6));
  assert.equal(receiver.latest().seq, 2);
});

// ---- 2. Server perform-relay & remote.html ----

test('validatePosePayload validates numbers, normalizes quaternions and rejects hostile payloads', () => {
  assert.ok(POSE_COMMANDS.includes('record'));
  const good = validatePosePayload({
    position: [1, 2, -3],
    quaternion: [0, 3, 0, 4],
    euler: { alpha: 90, beta: 85, gamma: -5, screen: 0 },
    fov: 42,
    focalMm: 35,
    dolly: 0.5,
    vertical: -0.25,
    command: 'mark',
    clientId: 'phone-1',
  });
  assert.equal(good.ok, true);
  assert.ok(near(good.pose.quaternion[1], 0.6, 1e-9));
  assert.ok(near(good.pose.quaternion[3], 0.8, 1e-9));

  const badCases = [
    null,
    [],
    {},
    { position: [1, 2] },
    { position: [NaN, 0, 0] },
    { position: [Infinity, 0, 0] },
    { position: [5000, 0, 0] },
    { quaternion: [0, 0, 0, 0] },
    { quaternion: [1, 0, 0] },
    { euler: { alpha: 0, beta: '90', gamma: 0 } },
    { fov: 2 },
    { fov: 200 },
    { focalMm: 2 },
    { dolly: 500 },
    { command: 'drop_table' },
    { clientId: '', fov: 50 },
  ];
  for (const payload of badCases) {
    const res = validatePosePayload(payload);
    assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(payload)}`);
  }
});

test('createPerformRelay serves GET/POST/SSE over HTTP, rejects bad bodies and cleans up subscribers', async () => {
  const seen = [];
  const relay = createPerformRelay({ onUpdate: (s) => seen.push(s) });
  const subSeen = [];
  const unsub = relay.subscribe((s) => subSeen.push(s));

  const server = createServer((req, res) => {
    relay.handleHttp(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Empty initial GET.
    const r0 = await fetch(`${base}/perform/pose`);
    assert.equal(r0.status, 200);
    assert.deepEqual(await r0.json(), { pose: null });

    // Open SSE subscriber.
    const ac = new AbortController();
    const sseRes = await fetch(`${base}/perform/pose/events`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    assert.match(decoder.decode(firstChunk.value), /: ready/);
    assert.equal(relay.clientCount(), 1);

    // POST valid pose + command.
    const r1 = await fetch(`${base}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ euler: { alpha: 10, beta: 80, gamma: 0 }, dolly: 0.4, fov: 45, command: 'play' }),
    });
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.seq, 1);
    assert.equal(body1.pose.command, 'play');
    assert.equal(body1.pose.commandSeq, 1);

    // SSE client received the broadcast.
    const sseChunk = await reader.read();
    const sseText = decoder.decode(sseChunk.value);
    assert.match(sseText, /^data: /);
    const parsedEvent = JSON.parse(sseText.replace(/^data:\s*/, '').trim());
    assert.equal(parsedEvent.seq, 1);
    assert.equal(parsedEvent.fov, 45);

    // Subsequent pose-only POST must not re-attach stale command.
    const r2 = await fetch(`${base}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dolly: 0.9 }),
    });
    assert.equal(r2.status, 200);
    const body2 = await r2.json();
    assert.equal(body2.pose.command, undefined);
    assert.equal(body2.pose.dolly, 0.9);
    assert.equal(body2.pose.fov, 45);

    // Bad JSON -> 400.
    const rBadJson = await fetch(`${base}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    assert.equal(rBadJson.status, 400);

    // Invalid numbers -> 400.
    const rBadNum = await fetch(`${base}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fov: 999 }),
    });
    assert.equal(rBadNum.status, 400);

    // Oversized body -> 413.
    const rBig = await fetch(`${base}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: ' '.repeat(MAX_POSE_BODY_BYTES + 16),
    });
    assert.equal(rBig.status, 413);

    // Unsupported method -> 405.
    const rMethod = await fetch(`${base}/perform/pose`, { method: 'DELETE' });
    assert.equal(rMethod.status, 405);

    // Receiver polling roundtrip against live relay.
    const rx = createRemotePoseReceiver({ url: `${base}/perform/pose`, EventSourceImpl: null, pollMs: 10 });
    rx.start();
    await new Promise((r) => setTimeout(r, 40));
    rx.stop();
    assert.equal(rx.latest().seq, 2);
    assert.equal(rx.latest().dolly, 0.9);

    ac.abort();
    await reader.cancel().catch(() => {});
    unsub();
    assert.equal(seen.length, 2);
    assert.equal(subSeen.length, 2);
  } finally {
    relay.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('web/remote.html provides gyro permission, lens slider, transport buttons and clean copy', () => {
  const html = readFileSync(new URL('../web/remote.html', import.meta.url), 'utf8');
  assert.match(html, /DeviceOrientationEvent\.requestPermission/);
  assert.match(html, /\/perform\/pose/);
  assert.match(html, /Record Pass/);
  assert.match(html, /Play/);
  assert.match(html, /Mark/);
  assert.match(html, /id="lensSlider"/);
  // No emojis in UI copy.
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
});

// ---- 3. WebMIDI manager & 100 Hz deterministic CC curves ----

test('parseMidiMessage and mapCcToParam decode MIDI bytes and snap scalars accurately', () => {
  const cc = parseMidiMessage(new Uint8Array([0xb2, 7, 127]));
  assert.deepEqual(cc, { type: 'cc', channel: 2, number: 7, value: 127, normalized: 1 });

  const noteOn = parseMidiMessage([0x90, 60, 100]);
  assert.equal(noteOn.type, 'noteon');
  assert.equal(noteOn.channel, 0);
  assert.equal(noteOn.number, 60);

  // Note-On with velocity 0 is Note-Off per MIDI 1.0 spec.
  const noteZero = parseMidiMessage([0x90, 60, 0]);
  assert.equal(noteZero.type, 'noteoff');

  const noteOff = parseMidiMessage([0x81, 64, 40]);
  assert.equal(noteOff.type, 'noteoff');
  assert.equal(noteOff.channel, 1);

  assert.equal(parseMidiMessage([0xf8]), null);
  assert.equal(parseMidiMessage([]), null);
  assert.equal(parseMidiMessage(null), null);

  const spec = { id: 'bloom', min: 0, max: 2, step: 0.05 };
  assert.equal(mapCcToParam(0, spec), 0);
  assert.equal(mapCcToParam(127, spec), 2);
  const mid = mapCcToParam(64, spec);
  assert.equal(mid, 1);
  assert.equal(bindingKey('cc', 2, 7), 'cc:2:7');
});

test('100 Hz MIDI curves match audio-source signalAt contract and round-trip serialization', () => {
  assert.equal(MIDI_CURVE_RATE, 100);
  assert.equal(MIDI_CURVE_VERSION, 1);
  assert.equal(MIDI_MAX_DURATION_SEC, 600);

  const curve = buildMidiCurve([
    { t: 0, value: 0 },
    { t: 0.5, value: 0.5 },
    { t: 1.0, value: 1.0 },
  ], 2.0);

  assert.equal(curve.rate, 100);
  assert.equal(curve.values instanceof Float32Array, true);
  assert.equal(curve.values.length, 201);

  // Parity with web/audio-source.js signalAt across interior & boundary points.
  for (const t of [-0.1, 0, 0.25, 0.495, 0.5, 0.75, 1.0, 1.99, 2.0, 3.0]) {
    assert.equal(midiCurveAt(curve, t), signalAt(curve, t));
  }
  assert.ok(near(midiCurveAt(curve, 0.25), 0, 1e-6));
  assert.ok(near(midiCurveAt(curve, 0.5), 0.5, 1e-6));
  assert.ok(near(midiCurveAt(curve, 1.25), 1.0, 1e-6));
  assert.equal(midiCurveAt(curve, 2.0), 0);

  const payload = serializeMidiCurves({ bloom: curve });
  assert.equal(payload.version, 1);
  assert.ok(payload.tracks.bloom.runs.length <= 4, 'RLE should compress constant regions tightly');

  const restored = deserializeMidiCurves(payload);
  assert.equal(restored.bloom.values instanceof Float32Array, true);
  assert.equal(restored.bloom.values.length, curve.values.length);
  for (let i = 0; i < curve.values.length; i++) {
    assert.ok(near(restored.bloom.values[i], curve.values[i], 1e-4));
  }

  // Hostile serialized curves are refused with clear errors.
  assert.throws(() => deserializeMidiCurves({ version: 99, rate: 100, tracks: {} }), /version/);
  assert.throws(() => deserializeMidiCurves({ version: 1, rate: 0, tracks: {} }), /rate/);
  assert.throws(() => deserializeMidiCurves({
    version: 1,
    rate: 100,
    tracks: { bloom: { duration: 1, runs: [[0.5, 50]] } },
  }), /expected 101/);
  assert.throws(() => deserializeMidiCurves({
    version: 1,
    rate: 100,
    tracks: { bloom: { duration: 1, runs: [[2.5, 101]] } },
  }), /out-of-range/);
});

test('createMidiManager handles MIDI Learn, momentary FX, preset snaps and 100 Hz recording', async () => {
  const paramEvents = [];
  const presetEvents = [];
  const fakeInput = { id: 'in-1', onmidimessage: null };
  const fakeAccess = {
    inputs: new Map([['in-1', fakeInput]]),
    onstatechange: null,
  };

  let now = 10;
  const mgr = createMidiManager({
    requestMIDIAccess: async () => fakeAccess,
    onParamChange: (id, value) => paramEvents.push([id, value]),
    onPresetTrigger: (name) => presetEvents.push(name),
    getCurrentTime: () => now,
  });

  const ok = await mgr.connect();
  assert.equal(ok, true);
  assert.equal(mgr.status().inputCount, 1);

  // Learn CC for bloom.
  mgr.startLearn({ kind: 'cc', id: 'bloom', min: 0, max: 2, step: 0.05, label: 'Bloom' });
  assert.equal(mgr.learningTarget().id, 'bloom');
  fakeInput.onmidimessage({ data: new Uint8Array([0xb0, 14, 64]) });
  assert.equal(mgr.learningTarget(), null);
  assert.equal(mgr.getBindings().length, 1);

  // Record a 1.0s CC sweep.
  mgr.startRecording(10);
  now = 10.0;
  fakeInput.onmidimessage({ data: new Uint8Array([0xb0, 14, 0]) });
  now = 10.5;
  fakeInput.onmidimessage({ data: new Uint8Array([0xb0, 14, 127]) });
  const curves = mgr.stopRecording(11.0);
  assert.ok(curves.bloom);
  assert.ok(near(midiCurveAt(curves.bloom, 0.2), 0, 1e-4));
  assert.ok(near(midiCurveAt(curves.bloom, 0.6), 1, 1e-4));
  assert.deepEqual(paramEvents, [['bloom', 0], ['bloom', 2]]);

  // Momentary Note-On / Note-Off override.
  mgr.bindNote({ channel: 0, note: 60, kind: 'momentary', id: 'glitch.amount', activeValue: 1, restValue: 0 });
  mgr.handleMessage([0x90, 60, 120], 12);
  mgr.handleMessage([0x80, 60, 0], 12.2);
  assert.deepEqual(paramEvents.slice(-2), [['glitch.amount', 1], ['glitch.amount', 0]]);

  // Preset trigger on Note-On only.
  mgr.bindNote({ channel: 0, note: 62, kind: 'preset', presetName: 'Neon' });
  mgr.handleMessage([0x90, 62, 100], 13);
  mgr.handleMessage([0x80, 62, 0], 13.1);
  assert.deepEqual(presetEvents, ['Neon']);

  // Unbind works and recorder standalone works too.
  assert.equal(mgr.unbind('cc:0:14'), true);
  assert.equal(mgr.unbind('cc:0:14'), false);
  mgr.disconnect();
  assert.equal(mgr.status().connected, false);

  const rec = createMidiCurveRecorder();
  rec.start(0);
  rec.recordEvent(0.1, 'grain', 0.5);
  rec.clear();
  assert.equal(rec.isRecording(), false);
});

// ---- 4. Depth-peak telekinesis tracking ----

const KINECT_INTRINSICS = Object.freeze({ fx: 365.4, fy: 365.4, cx: 256, cy: 212 });
const DEFAULT_CROP = Object.freeze({ crop: true, near: 0.3, far: 4.5, left: -2, right: 2, bottom: -2, top: 2 });

function paintPatch(buf, w, h, cx, cy, halfSize, mm) {
  for (let r = Math.max(0, cy - halfSize); r <= Math.min(h - 1, cy + halfSize); r++) {
    for (let c = Math.max(0, cx - halfSize); c <= Math.min(w - 1, cx + halfSize); c++) {
      buf[r * w + c] = mm;
    }
  }
}

test('trackDepthPeak finds closest coherent cluster, ignores spikes and rejects empty/out-of-crop frames', () => {
  const W = 512;
  const H = 424;
  assert.equal(TELEKINESIS_DEFAULTS.stride, 2);

  // 1. Empty frame (all zeros) & invalid inputs.
  const empty = new Uint16Array(W * H);
  assert.equal(trackDepthPeak(empty, W, H, KINECT_INTRINSICS, DEFAULT_CROP).found, false);
  assert.equal(trackDepthPeak(null, W, H, KINECT_INTRINSICS, DEFAULT_CROP).found, false);
  assert.equal(trackDepthPeak(new Uint16Array(10), W, H, KINECT_INTRINSICS, DEFAULT_CROP).found, false);

  // 2. Background at 3.0m, hand patch at (180, 160) at 1.0m, plus 2-pixel spike at 0.45m.
  const frame = new Uint16Array(W * H);
  frame.fill(3000);
  paintPatch(frame, W, H, 180, 160, 14, 1000);
  // Isolated 2-pixel noise spike much closer than the hand.
  frame[100 * W + 100] = 450;
  frame[100 * W + 102] = 450;

  const peak = trackDepthPeak(frame, W, H, KINECT_INTRINSICS, DEFAULT_CROP);
  assert.equal(peak.found, true);
  const expected = unprojectPixel(180, 160, 1.0, KINECT_INTRINSICS);
  assert.ok(near(peak.position[0], expected.x, 0.03), `x ${peak.position[0]} vs ${expected.x}`);
  assert.ok(near(peak.position[1], expected.y, 0.03), `y ${peak.position[1]} vs ${expected.y}`);
  assert.ok(near(peak.position[2], -1.0, 0.02), `z ${peak.position[2]} vs -1.0`);
  assert.ok(near(peak.depthM, 1.0, 0.02));
  assert.ok(peak.sampleCount >= 20);

  // 3. Out-of-crop frame: crop excludes everything closer than 1.5m and farther than 2.5m.
  const strictCrop = { crop: true, near: 1.5, far: 2.5, left: -2, right: 2, bottom: -2, top: 2 };
  assert.equal(trackDepthPeak(frame, W, H, KINECT_INTRINSICS, strictCrop).found, false);

  // Lateral crop excludes the hand on +X side (col 180 is positive x).
  const lateralCrop = { crop: true, near: 0.3, far: 2.0, left: -2, right: 0.0, bottom: -2, top: 2 };
  assert.equal(trackDepthPeak(frame, W, H, KINECT_INTRINSICS, lateralCrop).found, false);

  // 4. Two spatially separated objects at the same depth (1.2m): picks the denser cluster, not midpoint.
  const dual = new Uint16Array(W * H);
  paintPatch(dual, W, H, 100, 212, 16, 1200); // larger cluster on +X side
  paintPatch(dual, W, H, 412, 212, 6, 1200);  // smaller cluster on -X side
  const dualPeak = trackDepthPeak(dual, W, H, KINECT_INTRINSICS, DEFAULT_CROP);
  assert.equal(dualPeak.found, true);
  const denseCenter = unprojectPixel(100, 212, 1.2, KINECT_INTRINSICS);
  assert.ok(near(dualPeak.position[0], denseCenter.x, 0.05), `should track denser cluster, got x=${dualPeak.position[0]}`);
});

test('createTelekinesisTracker applies exponential smoothing and maps regionCentre, regionSoft, latticeCell', () => {
  const W = 512;
  const H = 424;
  const f1 = new Uint16Array(W * H);
  paintPatch(f1, W, H, 256, 212, 14, 1000);
  const f2 = new Uint16Array(W * H);
  paintPatch(f2, W, H, 156, 212, 14, 2000);

  const tracker = createTelekinesisTracker({
    enabled: true,
    smoothingAlpha: 0.5,
    mapSoft: true,
    mapLattice: true,
  });

  const s1 = tracker.update(f1, W, H, KINECT_INTRINSICS, DEFAULT_CROP);
  assert.equal(s1.found, true);
  assert.ok(near(s1.position[2], -1.0, 0.02));
  assert.ok(Array.isArray(s1.params.regionCentre));
  assert.ok(s1.params.regionSoft >= 0.01 && s1.params.regionSoft <= 1);
  assert.ok(s1.params.latticeCell >= 0.005 && s1.params.latticeCell <= 0.5);
  assert.equal(s1.params.cell, s1.params.latticeCell);

  // Second update at -2.0m with alpha=0.5 lands halfway at -1.5m.
  const s2 = tracker.update(f2, W, H, KINECT_INTRINSICS, DEFAULT_CROP);
  assert.equal(s2.found, true);
  assert.ok(near(s2.position[2], -1.5, 0.05), `expected smoothed z near -1.5, got ${s2.position[2]}`);

  // Disabling resets smoothed history.
  tracker.setEnabled(false);
  assert.equal(tracker.isEnabled(), false);
  assert.equal(tracker.lastState().found, false);

  // mapPeakToParams clamps out-of-bounds coordinates safely.
  const clamped = mapPeakToParams({ found: true, position: [9, -9, -12], depthM: 12, spreadM: 2 }, {
    mapSoft: true,
    mapLattice: true,
  });
  assert.deepEqual(clamped.regionCentre, [3, -3, -6]);
  assert.ok(clamped.regionSoft <= 1);
  assert.ok(clamped.latticeCell <= 0.5);
});

// ---- 5. Perform Panel UI builder ----

function makeStubDocument() {
  class StubElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this.parentNode = null;
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.id = '';
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) { this.children.splice(i, 1); child.parentNode = null; }
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatch(type) { for (const fn of this.listeners.get(type) ?? []) fn({ target: this }); }
    findRole(role) {
      if (this.getAttribute('data-role') === role) return this;
      for (const c of this.children) {
        const hit = c.findRole(role);
        if (hit) return hit;
      }
      return null;
    }
    allText() {
      return [this.textContent, ...this.children.map((c) => c.allText())].filter(Boolean).join(' ');
    }
  }
  const head = new StubElement('head');
  const body = new StubElement('body');
  return {
    head,
    body,
    createElement: (tag) => new StubElement(tag),
    getElementById: (id) => head.children.find((c) => c.id === id) ?? null,
  };
}

test('createPerformPanel builds all four performance sections, wires actions and contains no emojis', async () => {
  const doc = makeStubDocument();
  let camRec = false;
  let remoteOn = false;
  let copied = '';

  const midi = createMidiManager({ requestMIDIAccess: async () => ({ inputs: new Map(), onstatechange: null }) });
  midi.bindCc({ channel: 0, cc: 7, id: 'bloom', min: 0, max: 2, step: 0.05, label: 'Bloom' });
  const tk = createTelekinesisTracker();

  const panel = createPerformPanel({
    doc,
    container: doc.body,
    remoteUrl: 'http://192.168.1.5:8080/remote',
    clipboard: { writeText: async (txt) => { copied = txt; } },
    gamepad: { status: () => ({ connected: true, id: 'DualSense', speedMultiplier: 1, triggerMode: 'climb' }) },
    cameraRecorder: { isRecording: () => camRec, sampleCount: () => (camRec ? 12 : 0) },
    onToggleCameraRecord: () => { camRec = !camRec; },
    remote: { status: () => ({ running: remoteOn, connected: remoteOn }) },
    onToggleRemote: () => { remoteOn = !remoteOn; },
    midi,
    getParams: () => [{ id: 'bloom', label: 'Bloom', min: 0, max: 2, step: 0.05 }],
    telekinesis: tk,
  });

  // Verify copy button, toggles, and bindings rendering.
  assert.equal(panel.root.findRole('gamepad-status').textContent, 'DualSense · 1x');
  assert.equal(panel.root.findRole('remote-url').value, 'http://192.168.1.5:8080/remote');

  panel.root.findRole('remote-copy').dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(copied, 'http://192.168.1.5:8080/remote');

  panel.root.findRole('camera-record').dispatch('click');
  assert.equal(camRec, true);
  assert.equal(panel.root.findRole('camera-record').getAttribute('aria-pressed'), 'true');
  assert.match(panel.root.findRole('camera-record').textContent, /Stop Camera Pass \(12\)/);

  panel.root.findRole('telekinesis-toggle').dispatch('click');
  assert.equal(tk.isEnabled(), true);
  assert.equal(panel.root.findRole('telekinesis-toggle').getAttribute('aria-pressed'), 'true');

  panel.setRemoteUrl('http://10.0.0.2:8080/remote');
  assert.equal(panel.root.findRole('remote-url').value, 'http://10.0.0.2:8080/remote');

  // Plain concise copy only, zero emojis.
  assert.doesNotMatch(panel.root.allText(), /\p{Extended_Pictographic}/u);

  panel.destroy();
  assert.equal(doc.body.children.length, 0);
});
