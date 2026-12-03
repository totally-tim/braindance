import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUDIO_RATE, defaultConditioning, modulatedValue, signalAt } from '../web/audio-source.js';
import {
  AUDIO_BAND_NAMES, MAPPING_CURVES, analyseMultiBand, bandLevelsAt, checkMappings,
  detectOnsetTimes, evaluateMappings,
} from '../web/audio-bands.js';
import { computeLiveBands, createLiveAudioAnalyser } from '../web/live-audio.js';
import {
  SONIFY_SCALES, computeDepthAudioFeatures, createRoomSonifier, quantizeFrequency, sendMidiCc,
} from '../web/sonify.js';
import { EFFECT_RECIPES, createEffectLabDialog, synthesizeEffectFromPrompt } from '../web/effect-lab.js';
import { doorRefusal } from '../server/effect-door.js';
import { assembleShaders } from '../web/shader-assembly.js';
import { cloudSpine } from '../web/cloud-shader.js';
import { gradeSpine } from '../web/grade-shader.js';
import { moshSpine } from '../web/mosh-shader.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN_DIR = join(ROOT, 'effects-builtin');
const SPINES = { cloud: cloudSpine, grade: gradeSpine, mosh: moshSpine };

function loadBuiltinEffects() {
  return readdirSync(BUILTIN_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = join(BUILTIN_DIR, entry.name);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      const chunks = {};
      for (const c of manifest.chunks ?? []) {
        chunks[c.file] = readFileSync(join(dir, c.file), 'utf8');
      }
      return { id: entry.name, manifest, chunks };
    });
}

function makeSine(hz, durationSec = 1, amplitude = 0.5) {
  const frames = Math.round(AUDIO_RATE * durationSec);
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    samples[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / AUDIO_RATE);
  }
  return { samples: [samples], duration: durationSec, rate: AUDIO_RATE };
}

function makeKickTrack(beatTimesSec, durationSec = 2.2) {
  const frames = Math.round(AUDIO_RATE * durationSec);
  const samples = new Float32Array(frames);
  for (const beatSec of beatTimesSec) {
    const start = Math.round(beatSec * AUDIO_RATE);
    const len = Math.round(0.09 * AUDIO_RATE);
    for (let i = 0; i < len && start + i < frames; i++) {
      const t = i / AUDIO_RATE;
      const env = Math.exp(-t * 32);
      // Swept 160 -> 45 Hz kick body plus crisp broadband click transient for spectral flux.
      const freq = 45 + 115 * Math.exp(-t * 45);
      const click = i < 96 ? Math.sin(i * 1.9) * (1 - i / 96) * 0.7 : 0;
      samples[start + i] += Math.max(-1, Math.min(1, env * Math.sin(2 * Math.PI * freq * t) * 0.85 + click));
    }
  }
  return { samples: [samples], duration: durationSec, rate: AUDIO_RATE };
}

const flatSettings = () => Object.assign(defaultConditioning(), {
  gain: 0,
  floor: -96,
  ceiling: 0,
  attack: 0,
  release: 0,
});

// ---- Axis 4.1: Multi-band + Onset + Multi-mapping

test('analyseMultiBand isolates sub, low, mid, and high frequency bands cleanly and preserves stereo', () => {
  assert.deepEqual(Array.from(AUDIO_BAND_NAMES), ['sub', 'low', 'mid', 'high', 'onset']);
  assert.deepEqual(Array.from(MAPPING_CURVES), ['linear', 'exp', 'log', 'step']);

  const s = flatSettings();
  const subTone = analyseMultiBand(makeSine(45), s);
  const lowTone = analyseMultiBand(makeSine(150), s);
  const midTone = analyseMultiBand(makeSine(1000), s);
  const hiTone = analyseMultiBand(makeSine(6000), s);

  const subAt = bandLevelsAt(subTone, 0.5);
  assert.ok(subAt.sub > 0.25, `expected strong sub level for 45 Hz tone, got ${subAt.sub}`);
  assert.ok(subAt.sub > subAt.low * 2.5);
  assert.ok(subAt.sub > subAt.mid * 10);
  assert.ok(subAt.sub > subAt.high * 20);

  const lowAt = bandLevelsAt(lowTone, 0.5);
  assert.ok(lowAt.low > 0.25, `expected strong low level for 150 Hz tone, got ${lowAt.low}`);
  assert.ok(lowAt.low > lowAt.sub * 2.2);
  assert.ok(lowAt.low > lowAt.mid * 2);
  assert.ok(lowAt.low > lowAt.high * 20);

  const midAt = bandLevelsAt(midTone, 0.5);
  assert.ok(midAt.mid > 0.25, `expected strong mid level for 1000 Hz tone, got ${midAt.mid}`);
  assert.ok(midAt.mid > midAt.sub * 20);
  assert.ok(midAt.mid > midAt.low * 8);
  assert.ok(midAt.mid > midAt.high * 4);

  const hiAt = bandLevelsAt(hiTone, 0.5);
  assert.ok(hiAt.high > 0.25, `expected strong high level for 6000 Hz tone, got ${hiAt.high}`);
  assert.ok(hiAt.high > hiAt.sub * 20);
  assert.ok(hiAt.high > hiAt.low * 20);
  assert.ok(hiAt.high > hiAt.mid * 4);

  // Opposite-phase stereo channels must not cancel out.
  const mono = makeSine(1000, 0.5, 0.4);
  const stereo = {
    ...mono,
    samples: [mono.samples[0], mono.samples[0].map((v) => -v)],
  };
  const monoMid = signalAt(analyseMultiBand(mono, s).mid, 0.25);
  const stereoMid = signalAt(analyseMultiBand(stereo, s).mid, 0.25);
  assert.ok(Math.abs(monoMid - stereoMid) < 1e-6);

  // Empty PCM yields zeroed curves safely.
  const empty = analyseMultiBand({ samples: [new Float32Array(0)], duration: 0, rate: AUDIO_RATE }, s);
  assert.equal(empty.duration, 0);
  assert.equal(signalAt(empty.sub, 0), 0);
});

test('analyseMultiBand + detectOnsetTimes detects synthetic kick beats accurately and stays quiet on silence/sustain', () => {
  const expectedBeats = [0.25, 0.75, 1.25, 1.75];
  const track = makeKickTrack(expectedBeats, 2.2);
  const bands = analyseMultiBand(track, flatSettings());
  const detected = detectOnsetTimes(bands.onset, 0.35, 0.12);

  assert.equal(detected.length, expectedBeats.length, `expected 4 beats, got ${JSON.stringify(detected)}`);
  for (let i = 0; i < expectedBeats.length; i++) {
    assert.ok(
      Math.abs(detected[i] - expectedBeats[i]) <= 0.025,
      `beat ${i} drifted: expected ${expectedBeats[i]}s, got ${detected[i]}s`,
    );
  }

  // Silence produces zero onsets.
  const silence = analyseMultiBand(makeSine(100, 1, 0), flatSettings());
  assert.deepEqual(detectOnsetTimes(silence.onset, 0.2, 0.08), []);

  // Sustained sine wave has no onset spikes in its steady body (after initial attack).
  const sustain = analyseMultiBand(makeSine(440, 1.2, 0.4), flatSettings());
  const lateOnsets = detectOnsetTimes(sustain.onset, 0.25, 0.08).filter((t) => t > 0.15);
  assert.deepEqual(lateOnsets, []);

  // Works on raw typed arrays as well as curve objects, and enforces minGapSec.
  const raw = new Float32Array(100);
  raw[10] = 0.9;
  raw[14] = 0.8; // 0.04s later -> suppressed by minGapSec 0.1
  raw[40] = 0.75;
  assert.deepEqual(detectOnsetTimes(raw, 0.5, 0.1), [0.09, 0.39]);
});

test('checkMappings validates contracts and evaluateMappings drives multiple clips + project post-chain', () => {
  const valid = checkMappings([
    { band: 'sub', clip: 'c1', param: 'ripple.amount', depth: 0.2 },
    { band: 'onset', clip: 'c1', param: 'ripple.amount', depth: 0.1, curve: 'exp' },
    { band: 'high', clip: null, param: 'halation.amount', depth: 0.5, threshold: 0.2, curve: 'log' },
    { band: 'mid', clip: 'c2', param: 'glitch.amount', depth: 0.4, enabled: false },
  ]);
  assert.equal(valid.length, 4);
  assert.deepEqual(checkMappings(null), []);

  for (const bad of [
    'not-array',
    [{ band: 'ultra', clip: null, param: 'grain.amount', depth: 1 }],
    [{ band: 'sub', clip: null, param: 'invalidParam', depth: 1 }],
    [{ band: 'sub', clip: '', param: 'grain.amount', depth: 1 }],
    [{ band: 'sub', clip: null, param: 'grain.amount', depth: Infinity }],
    [{ band: 'sub', clip: null, param: 'grain.amount', depth: 1, curve: 'cubic' }],
    [{ band: 'sub', clip: null, param: 'grain.amount', depth: 1, threshold: 1.5 }],
  ]) {
    assert.throws(() => checkMappings(bad));
  }

  // Evaluate against live instantaneous snapshot (works identically for live mic + offline curves).
  const liveSnapshot = { sub: 0.5, low: 0.2, mid: 0.9, high: 0.6, onset: 0.5 };
  const results = evaluateMappings(liveSnapshot, 0, valid);
  assert.equal(results.length, 2); // c2 mapping is disabled; c1 has two bands summed

  const c1 = results.find((r) => r.clip === 'c1' && r.param === 'ripple.amount');
  assert.ok(c1);
  // sub: 0.5 * 0.2 = 0.1; onset (exp): 0.5^2 * 0.1 = 0.025 -> total 0.125
  assert.ok(Math.abs(c1.delta - 0.125) < 1e-6);
  assert.equal(c1.sources.length, 2);
  assert.equal(modulatedValue(0.05, 1, c1.delta, 0, 0.2), 0.175);

  const post = results.find((r) => r.clip === null && r.param === 'halation.amount');
  assert.ok(post);
  // high=0.6, threshold=0.2 -> (0.6-0.2)/0.8 = 0.5; log curve = sqrt(0.5); * 0.5
  assert.ok(Math.abs(post.delta - Math.sqrt(0.5) * 0.5) < 1e-6);
});

// ---- Axis 4.2: Live Mic Analyser

test('computeLiveBands separates bands and detects spectral-flux onset spikes', () => {
  const fftSize = 2048;
  const sampleRate = 48000;
  const bins = fftSize / 2;
  const binHz = sampleRate / fftSize;

  const quiet = new Float32Array(bins).fill(-90);
  const subFrame = new Float32Array(bins).fill(-90);
  // Fill bins around 50 Hz (bin ~2)
  subFrame[Math.round(50 / binHz)] = -6;
  const resSub = computeLiveBands(subFrame, quiet, sampleRate, fftSize);
  assert.ok(resSub.sub > 0.4 && resSub.mid === 0 && resSub.high === 0);

  const hiFrame = new Float32Array(bins).fill(-90);
  for (let k = Math.round(3000 / binHz); k < Math.round(7000 / binHz); k++) hiFrame[k] = -10;
  const resBurst = computeLiveBands(hiFrame, quiet, sampleRate, fftSize);
  assert.ok(resBurst.high > 0.3);
  assert.ok(resBurst.onset > 0.5, `expected onset burst on sudden spectral jump, got ${resBurst.onset}`);

  // Steady repeated frame has zero positive flux.
  const resSteady = computeLiveBands(hiFrame, hiFrame, sampleRate, fftSize);
  assert.equal(resSteady.onset, 0);
});

test('createLiveAudioAnalyser handles permission failure gracefully and tears down tracks cleanly on stop', async () => {
  const errors = [];
  const noMic = createLiveAudioAnalyser({
    mediaDevices: null,
    onError: (e) => errors.push(e),
  });
  const failRes = await noMic.start();
  assert.equal(failRes.ok, false);
  assert.ok(errors.length === 1);
  assert.deepEqual(noMic.read(), { sub: 0, low: 0, mid: 0, high: 0, onset: 0 });

  const denied = createLiveAudioAnalyser({
    mediaDevices: {
      getUserMedia: async () => {
        const err = new Error('denied');
        err.name = 'NotAllowedError';
        throw err;
      },
    },
    AudioContextCtor: class {},
  });
  const deniedRes = await denied.start();
  assert.equal(deniedRes.ok, false);
  assert.match(deniedRes.error, /denied/i);

  // Mock live stream + AudioContext verifying no destination routing and full track teardown.
  let trackStopped = false;
  let contextClosed = false;
  let connectedToDestination = false;
  const destinationToken = { kind: 'destination' };

  class MockAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = 'running';
      this.destination = destinationToken;
    }
    createMediaStreamSource() {
      return {
        connect: (target) => { if (target === destinationToken) connectedToDestination = true; },
        disconnect: () => {},
      };
    }
    createAnalyser() {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.5,
        get frequencyBinCount() { return this.fftSize / 2; },
        getFloatFrequencyData: (buf) => {
          buf.fill(-80);
          buf[2] = -6; // ~47 Hz sub
          buf[42] = -12; // ~984 Hz mid
        },
        disconnect: () => {},
      };
    }
    async close() { contextClosed = true; }
  }

  const analyser = createLiveAudioAnalyser({
    mediaDevices: {
      getUserMedia: async () => ({
        getTracks: () => [{ label: 'Loopback 1', stop: () => { trackStopped = true; } }],
        getAudioTracks: () => [{ label: 'Loopback 1', stop: () => { trackStopped = true; } }],
      }),
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'dev-1', label: 'Loopback 1' },
        { kind: 'videoinput', deviceId: 'cam-1', label: 'Camera' },
      ],
    },
    AudioContextCtor: MockAudioContext,
  });

  const devices = await analyser.listDevices();
  assert.deepEqual(devices, [{ deviceId: 'dev-1', label: 'Loopback 1' }]);

  const okRes = await analyser.start();
  assert.equal(okRes.ok, true);
  assert.equal(connectedToDestination, false);
  assert.equal(analyser.status().running, true);

  analyser.setConditioning({ attack: 0, release: 50, floor: -60, ceiling: -6 });
  const reading = analyser.read(1000);
  assert.ok(reading.sub > 0.3 && reading.sub <= 1);
  assert.ok(reading.mid > 0 && reading.mid <= 1);

  analyser.stop();
  assert.equal(trackStopped, true);
  assert.equal(contextClosed, true);
  assert.equal(analyser.status().running, false);
  assert.deepEqual(analyser.read(1016), { sub: 0, low: 0, mid: 0, high: 0, onset: 0 });
});

// ---- Axis 4.3: Room Sonification & MIDI CC

test('computeDepthAudioFeatures extracts energy, nearestM, centroidY, and density inside Region Box', () => {
  const w = 32;
  const h = 32;
  const intr = { fx: 32, fy: 32, cx: 16, cy: 16 };
  const region = { centre: [0, 0, -2.0], half: [1.0, 1.0, 1.0], round: 0, soft: 0.05 };

  // Empty depth frame
  const empty = new Uint16Array(w * h);
  assert.deepEqual(computeDepthAudioFeatures(empty, w, h, intr, region), {
    energy: 0, nearestM: null, centroidY: 0.5, density: 0, count: 0,
  });

  // Points strictly outside the region box (5.0 m away, box ends at 3.05 m)
  const farFrame = new Uint16Array(w * h).fill(5000);
  assert.deepEqual(computeDepthAudioFeatures(farFrame, w, h, intr, region), {
    energy: 0, nearestM: null, centroidY: 0.5, density: 0, count: 0,
  });

  // Cluster near the top of the frame (small row -> positive y) at 1.5 m
  const topFrame = new Uint16Array(w * h);
  for (let row = 4; row < 10; row++) {
    for (let col = 12; col < 20; col++) {
      topFrame[row * w + col] = 1500;
    }
  }
  // Cluster near the bottom of the frame (large row -> negative y) at 2.4 m
  const botFrame = new Uint16Array(w * h);
  for (let row = 22; row < 28; row++) {
    for (let col = 12; col < 20; col++) {
      botFrame[row * w + col] = 2400;
    }
  }

  const topFeat = computeDepthAudioFeatures(topFrame, w, h, intr, region);
  const botFeat = computeDepthAudioFeatures(botFrame, w, h, intr, region);

  assert.equal(topFeat.nearestM, 1.5);
  assert.equal(botFeat.nearestM, 2.4);
  assert.ok(topFeat.centroidY > 0.65, `expected high centroidY for upper cluster, got ${topFeat.centroidY}`);
  assert.ok(botFeat.centroidY < 0.35, `expected low centroidY for lower cluster, got ${botFeat.centroidY}`);
  assert.ok(topFeat.density > 0 && topFeat.density < 1);
  assert.ok(topFeat.energy > botFeat.energy, 'closer cluster should have higher energy');

  // Motion relative to previous frame increases energy
  const movedFrame = new Uint16Array(topFrame);
  for (let i = 0; i < movedFrame.length; i++) if (movedFrame[i] > 0) movedFrame[i] = 1300;
  const stillFeat = computeDepthAudioFeatures(topFrame, w, h, intr, region, topFrame);
  const motionFeat = computeDepthAudioFeatures(movedFrame, w, h, intr, region, topFrame);
  assert.ok(motionFeat.energy > stillFeat.energy);
});

test('quantizeFrequency, sendMidiCc, and createRoomSonifier ramp smoothly and emit MIDI CC', async () => {
  assert.deepEqual(Array.from(SONIFY_SCALES), ['pentatonic', 'minor-pentatonic', 'chromatic', 'off']);

  // Root MIDI 69 (A4 = 440 Hz) at normalized 0 -> exactly 440 Hz
  assert.ok(Math.abs(quantizeFrequency(0, { rootMidi: 69, octaves: 1, scale: 'pentatonic' }) - 440) < 1e-6);
  // Top of 1 octave -> 880 Hz
  assert.ok(Math.abs(quantizeFrequency(1, { rootMidi: 69, octaves: 1, scale: 'pentatonic' }) - 880) < 1e-6);
  // Continuous mode gives intermediate frequencies between semitones
  const cont = quantizeFrequency(0.5, { rootMidi: 69, octaves: 1, quantize: false });
  assert.ok(Math.abs(cont - 440 * Math.SQRT2) < 1e-4);

  const sent = [];
  const fakeMidi = { send: (bytes) => sent.push([...bytes]) };
  assert.deepEqual([...sendMidiCc(fakeMidi, 2, 74, 0.5, { normalized: true })], [0xb2, 74, 64]);
  assert.deepEqual([...sendMidiCc(fakeMidi, 0, 1, 100)], [0xb0, 1, 100]);
  assert.equal(sendMidiCc(null, 0, 1, 64), null);

  let initialMasterGain = null;
  let rampTargets = [];
  let oscStopped = 0;

  const makeParam = (onSet) => ({
    value: 0,
    setValueAtTime(v) { this.value = v; onSet?.(v); },
    setTargetAtTime(v) { this.value = v; rampTargets.push(v); },
    linearRampToValueAtTime(v) { this.value = v; rampTargets.push(v); },
    cancelScheduledValues() {},
  });

  class MockSynthContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'running';
      this.destination = {};
    }
    createOscillator() {
      return {
        type: 'sine',
        frequency: makeParam(),
        detune: makeParam(),
        connect() {},
        disconnect() {},
        start() {},
        stop() { oscStopped++; },
      };
    }
    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: makeParam(),
        Q: makeParam(),
        connect() {},
        disconnect() {},
      };
    }
    createGain() {
      return {
        gain: makeParam((v) => { initialMasterGain = v; }),
        connect() {},
        disconnect() {},
      };
    }
    async close() {}
  }

  sent.length = 0;
  const sonifier = createRoomSonifier({
    AudioContextCtor: MockSynthContext,
    fadeSec: 0,
    volume: 0.4,
  });
  sonifier.setMidiOutput(fakeMidi, { channel: 1 });
  sonifier.setOptions({ scale: 'minor-pentatonic', rootMidi: 48 });

  const started = await sonifier.start();
  assert.equal(started.ok, true);
  assert.equal(initialMasterGain, 0, 'master gain must start at 0 to avoid clicks');

  sonifier.update({ energy: 0.75, nearestM: 1.4, centroidY: 0.6, density: 0.5 });
  assert.equal(sonifier.status().running, true);
  assert.ok(Math.abs(sonifier.status().gain - 0.3) < 1e-6);
  assert.equal(sent.length, 3); // energy, pitch, density CCs
  assert.ok(rampTargets.length > 0);

  sonifier.stop({ immediate: true });
  assert.equal(sonifier.status().running, false);
  assert.equal(oscStopped, 3);
});

// ---- Axis 4.4: Effect Lab + Prompt-to-Effect Synthesizer

test('every built-in prompt recipe and custom prompt passes real effect-door.js and assembleShaders', () => {
  const shipped = loadBuiltinEffects();
  assert.ok(shipped.length >= 16, `expected shipped builtins, found ${shipped.length}`);
  const shippedIds = shipped.map((p) => p.id);

  const promptsByRecipe = [
    ['waxmelt', 'wax melt'],
    ['solarize', 'solarize'],
    ['vortextwist', 'vortex twist'],
    ['pulserings', 'pulse rings'],
    ['hologram', 'hologram shimmer'],
    ['prismscatter', 'prism scatter'],
    ['kaleidoscope', 'kaleidoscope mandala'],
    ['pixeldrift', 'pixel drift'],
  ];

  // Confirm test covers every exported recipe.
  assert.deepEqual(promptsByRecipe.map(([r]) => r), Array.from(EFFECT_RECIPES));

  const allGenerated = [];
  const usedIds = [...shippedIds];

  for (const [expectedRecipe, prompt] of promptsByRecipe) {
    const pkg = synthesizeEffectFromPrompt(prompt, usedIds);
    assert.equal(pkg.recipe, expectedRecipe, `prompt "${prompt}" picked unexpected recipe ${pkg.recipe}`);
    assert.equal(pkg.manifest.id, pkg.id);
    assert.equal(pkg.manifest.params.amount.def, 0, `${pkg.id} master default must be inert (0)`);

    // Zero preprocessor directives anywhere.
    for (const [file, glsl] of Object.entries(pkg.chunks)) {
      assert.equal(/^\s*#/m.test(glsl), false, `${pkg.id}/${file} contains a preprocessor directive`);
    }

    // Must pass the real server/effect-door.js beside every shipped package.
    const refusal = doorRefusal(pkg, { beside: shipped, spines: SPINES });
    assert.equal(refusal, null, `effect-door refused ${pkg.id}: ${refusal}`);

    // Must assemble cleanly into real shaders.
    const assembled = assembleShaders(SPINES, [...shipped, pkg]);
    for (const text of Object.values(pkg.chunks)) {
      const combined = assembled.cloud.vertexShader + assembled.cloud.fragmentShader + assembled.grade.fragmentShader;
      assert.ok(combined.includes(text), `assembled shaders missing chunk from ${pkg.id}`);
    }

    allGenerated.push(pkg);
    usedIds.push(pkg.id);
  }

  // Installing ALL synthesized recipes simultaneously beside all shipped effects must also pass!
  for (const pkg of allGenerated) {
    const beside = [...shipped, ...allGenerated.filter((p) => p.id !== pkg.id)];
    const refusal = doorRefusal(pkg, { beside, spines: SPINES });
    assert.equal(refusal, null, `multi-install door refusal for ${pkg.id}: ${refusal}`);
  }
  const combinedAll = assembleShaders(SPINES, [...shipped, ...allGenerated]);
  assert.ok(combinedAll.cloud.vertexShader.length > 0 && combinedAll.grade.fragmentShader.length > 0);

  // Arbitrary custom prompts (spatial, grade, tone) + collision suffixing also pass the door!
  for (const customPrompt of ['floating ribbon wave', 'retro crt glow', 'emerald mist', 'wax melt']) {
    const pkg = synthesizeEffectFromPrompt(customPrompt, usedIds);
    assert.equal(usedIds.includes(pkg.id), false, `duplicate id generated: ${pkg.id}`);
    const refusal = doorRefusal(pkg, { beside: [...shipped, ...allGenerated], spines: SPINES });
    assert.equal(refusal, null, `custom prompt "${customPrompt}" (${pkg.id}) refused: ${refusal}`);
    allGenerated.push(pkg);
    usedIds.push(pkg.id);
  }
});

test('createEffectLabDialog lists effects, synthesizes, surfaces 409 door errors, hot-loads, and deletes', async () => {
  // Minimal DOM mock for bare Node verification.
  class MockEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.style = {};
      this.attrs = {};
      this.listeners = new Map();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.placeholder = '';
      this.hidden = false;
      this.disabled = false;
      this.id = '';
    }
    setAttribute(k, v) { this.attrs[k] = v; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.children.push(node); return node; }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    remove() { this.removed = true; }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    async click() {
      for (const fn of this.listeners.get('click') ?? []) await fn({ target: this });
    }
  }

  const head = new MockEl('head');
  const body = new MockEl('body');
  const mockDoc = {
    head,
    body,
    getElementById: () => null,
    createElement: (tag) => new MockEl(tag),
  };

  const shipped = loadBuiltinEffects();
  const store = new Map(shipped.map((p) => [p.id, { ...p, builtin: true }]));
  let hotloadCalls = 0;

  const mockFetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (url === '/effects' && method === 'GET') {
      const list = [...store.values()].map((p) => ({
        id: p.id, version: p.manifest.version, title: p.manifest.title, rev: 'sha256:0', builtin: p.builtin,
      }));
      return { ok: true, status: 200, json: async () => ({ effects: list, generation: 1 }) };
    }
    const fileMatch = url.match(/^\/effects\/([^/]+)\/file\/([^/]+)$/);
    if (fileMatch && method === 'GET') {
      const pkg = store.get(decodeURIComponent(fileMatch[1]));
      const text = pkg?.chunks?.[decodeURIComponent(fileMatch[2])];
      return text !== undefined
        ? { ok: true, status: 200, text: async () => text }
        : { ok: false, status: 404, text: async () => 'missing' };
    }
    const idMatch = url.match(/^\/effects\/([^/]+)$/);
    if (idMatch) {
      const id = decodeURIComponent(idMatch[1]);
      if (method === 'GET') {
        const pkg = store.get(id);
        return pkg
          ? { ok: true, status: 200, json: async () => ({ id: pkg.id, manifest: pkg.manifest, builtin: pkg.builtin }) }
          : { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
      }
      if (method === 'PUT') {
        const parsed = JSON.parse(init.body);
        const cand = { id, manifest: parsed.manifest, chunks: parsed.chunks };
        const beside = [...store.values()].filter((p) => p.id !== id);
        const refusal = doorRefusal(cand, { beside, spines: SPINES });
        if (refusal) return { ok: false, status: 409, json: async () => ({ error: refusal }) };
        store.set(id, { ...cand, builtin: false });
        return { ok: true, status: 200, json: async () => ({ id, rev: 'sha256:new' }) };
      }
      if (method === 'DELETE') {
        store.delete(id);
        return { ok: true, status: 200, json: async () => ({ id, removed: true }) };
      }
    }
    return { ok: false, status: 404, json: async () => ({ error: 'unknown route' }) };
  };

  const dialog = createEffectLabDialog({
    document: mockDoc,
    fetch: mockFetch,
    onHotload: () => { hotloadCalls++; },
  });

  await dialog.open();
  assert.equal(dialog.element.hidden, false);

  // Locate controls inside the rendered tree
  const findAll = (node, pred, out = []) => {
    if (pred(node)) out.push(node);
    for (const c of node.children ?? []) findAll(c, pred, out);
    return out;
  };
  const promptInput = findAll(dialog.element, (n) => n.attrs?.['aria-label'] === 'Effect prompt')[0];
  const codeEl = findAll(dialog.element, (n) => n.className === 'effect-lab-code')[0];
  const synthBtn = findAll(dialog.element, (n) => n.textContent === 'Synthesize')[0];
  const hotloadBtn = findAll(dialog.element, (n) => n.textContent === 'Hot-Load')[0];
  const deleteBtn = findAll(dialog.element, (n) => n.textContent === 'Delete user copy')[0];
  const statusEl = findAll(dialog.element, (n) => n.className === 'effect-lab-status')[0];

  // Synthesize "wax melt" and hot-load into the mock server (validated by real effect-door.js!).
  promptInput.value = 'wax melt';
  await synthBtn.click();
  assert.match(statusEl.textContent, /waxmelt/);

  // Inject an invalid master default (non-zero) and verify exact effect-door 409 refusal surfaces inline.
  const originalManifest = codeEl.value;
  const broken = JSON.parse(originalManifest);
  broken.params.amount.def = 0.2;
  codeEl.value = JSON.stringify(broken, null, 2);
  await hotloadBtn.click();
  assert.equal(statusEl.dataset.state, 'error');
  assert.match(statusEl.textContent, /master and defaults to 0\.2/);
  assert.equal(hotloadCalls, 0);

  // Restore valid manifest and hot-load cleanly.
  codeEl.value = originalManifest;
  await hotloadBtn.click();
  assert.equal(statusEl.dataset.state, 'ok');
  assert.equal(hotloadCalls, 1);
  assert.equal(store.has('waxmelt'), true);

  // Deleting user copy removes it and triggers hotload refresh.
  await deleteBtn.click();
  assert.equal(store.has('waxmelt'), false);
  assert.equal(hotloadCalls, 2);

  dialog.close();
  assert.equal(dialog.element.hidden, true);
  dialog.destroy();
  assert.equal(dialog.element.removed, true);
});
