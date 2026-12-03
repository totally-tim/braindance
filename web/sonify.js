// Room sonification: 3D depth feature extraction inside the Region Box, ambient synth, and MIDI CC out.

import { unprojectPixel } from './crop-box.js';
import { DEPTH_H, DEPTH_W } from './format.js';

export const SONIFY_SCALES = Object.freeze(['pentatonic', 'minor-pentatonic', 'chromatic', 'off']);

const SCALE_INTERVALS = Object.freeze({
  pentatonic: Object.freeze([0, 2, 4, 7, 9]),
  'minor-pentatonic': Object.freeze([0, 3, 5, 7, 10]),
  chromatic: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
});

const DEFAULT_REGION = Object.freeze({
  cx: 0, cy: 0, cz: -2.0,
  hx: 1.5, hy: 1.2, hz: 1.5,
  round: 0, soft: 0.05,
});

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function readVec3(src, fallback) {
  if (!src) return fallback;
  if (Array.isArray(src) || ArrayBuffer.isView(src)) {
    const x = Number(src[0]), y = Number(src[1]), z = Number(src[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
    return fallback;
  }
  if (typeof src === 'object') {
    const x = Number(src.x), y = Number(src.y), z = Number(src.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  return fallback;
}

function normalizeRegion(region) {
  if (!region || typeof region !== 'object') return DEFAULT_REGION;
  const c = readVec3(region.centre ?? region.center ?? region.regionCentre, [DEFAULT_REGION.cx, DEFAULT_REGION.cy, DEFAULT_REGION.cz]);
  const h = readVec3(region.half ?? region.regionHalf, [DEFAULT_REGION.hx, DEFAULT_REGION.hy, DEFAULT_REGION.hz]);
  const round = Number.isFinite(region.round ?? region.regionRound) ? Math.max(0, region.round ?? region.regionRound) : DEFAULT_REGION.round;
  const soft = Number.isFinite(region.soft ?? region.regionSoft) ? Math.max(1e-4, region.soft ?? region.regionSoft) : DEFAULT_REGION.soft;
  return {
    cx: c[0], cy: c[1], cz: c[2],
    hx: Math.max(1e-3, Math.abs(h[0])),
    hy: Math.max(1e-3, Math.abs(h[1])),
    hz: Math.max(1e-3, Math.abs(h[2])),
    round,
    soft,
  };
}

function normalizeIntrinsics(intrinsics, width, height) {
  if (!intrinsics || typeof intrinsics !== 'object') {
    return { fx: 365.456, fy: 365.456, cx: width * 0.5, cy: height * 0.5 };
  }
  const fx = intrinsics.fx ?? intrinsics.focal?.x ?? 365.456;
  const fy = intrinsics.fy ?? intrinsics.focal?.y ?? 365.456;
  const cx = intrinsics.cx ?? intrinsics.center?.x ?? width * 0.5;
  const cy = intrinsics.cy ?? intrinsics.center?.y ?? height * 0.5;
  return { fx, fy, cx, cy };
}

/** Signed distance to a rounded box, matching `sdRoundBox` in `web/cloud-shader.js`. */
function sdRoundBox(px, py, pz, r) {
  const qx = Math.abs(px - r.cx) - r.hx;
  const qy = Math.abs(py - r.cy) - r.hy;
  const qz = Math.abs(pz - r.cz) - r.hz;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const oz = qz > 0 ? qz : 0;
  const outside = Math.hypot(ox, oy, oz);
  const inside = Math.min(Math.max(qx, qy, qz), 0);
  return outside + inside - r.round;
}

function smoothstep01(edge1, x) {
  const t = clamp01(x / edge1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes real-time spatial audio features from a depth frame inside the Region Box.
 * Returns `{ energy, nearestM, centroidY, density, count }` with normalized 0..1 scalars.
 */
export function computeDepthAudioFeatures(
  depthU16,
  width = DEPTH_W,
  height = DEPTH_H,
  intrinsics = null,
  region = null,
  prevDepthU16 = null,
) {
  if (!depthU16 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { energy: 0, nearestM: null, centroidY: 0.5, density: 0, count: 0 };
  }
  const w = Math.floor(width);
  const h = Math.floor(height);
  const needed = w * h;
  if (depthU16.length < needed) {
    return { energy: 0, nearestM: null, centroidY: 0.5, density: 0, count: 0 };
  }

  const intr = normalizeIntrinsics(intrinsics, w, h);
  const reg = normalizeRegion(region);
  const stride = w > 128 && h > 128 ? 2 : 1;
  const hasPrev = prevDepthU16 && prevDepthU16.length >= needed;
  const pt = { x: 0, y: 0, z: 0 };

  let sampled = 0;
  let weightSum = 0;
  let weightedY = 0;
  let nearestM = Infinity;
  let motionSum = 0;
  let count = 0;

  for (let row = 0; row < h; row += stride) {
    const rowOff = row * w;
    for (let col = 0; col < w; col += stride) {
      sampled++;
      const idx = rowOff + col;
      const mm = depthU16[idx];
      if (mm === 0) continue;
      const zM = mm * 0.001;
      unprojectPixel(col, row, zM, intr, pt);
      const sd = sdRoundBox(pt.x, pt.y, pt.z, reg);
      if (sd >= reg.soft) continue;
      const weight = sd <= 0 ? 1 : 1 - smoothstep01(reg.soft, sd);
      if (weight <= 0) continue;

      count++;
      weightSum += weight;
      weightedY += pt.y * weight;
      if (zM < nearestM) nearestM = zM;
      if (hasPrev) {
        const prevMm = prevDepthU16[idx];
        if (prevMm > 0) {
          const diffM = Math.abs(mm - prevMm) * 0.001;
          motionSum += Math.min(1, diffM / 0.25) * weight;
        }
      }
    }
  }

  if (count === 0 || weightSum <= 0) {
    return { energy: 0, nearestM: null, centroidY: 0.5, density: 0, count: 0 };
  }

  const density = clamp01(weightSum / Math.max(1, sampled));
  const meanY = weightedY / weightSum;
  const spanY = Math.max(1e-3, (reg.hy + reg.round) * 2);
  const centroidY = clamp01((meanY - (reg.cy - reg.hy - reg.round)) / spanY);

  const nearZ = Math.max(0.05, -reg.cz - reg.hz - reg.round);
  const farZ = Math.max(nearZ + 0.1, -reg.cz + reg.hz + reg.round);
  const proximity = clamp01(1 - (nearestM - nearZ) / (farZ - nearZ));
  const presence = clamp01(Math.sqrt(density) * (0.4 + 0.6 * proximity));
  const motion = hasPrev ? clamp01(motionSum / weightSum) : 0;
  const energy = hasPrev ? clamp01(0.65 * presence + 0.35 * motion) : presence;

  return { energy, nearestM, centroidY, density, count };
}

/** Maps a 0..1 vertical centroid to a musical frequency in Hz, optionally scale-quantized. */
export function quantizeFrequency(normalizedPitch, options = {}) {
  const x = clamp01(Number.isFinite(normalizedPitch) ? normalizedPitch : 0.5);
  const rootMidi = Number.isFinite(options.rootMidi) ? options.rootMidi : 48;
  const octaves = Number.isFinite(options.octaves) && options.octaves > 0 ? options.octaves : 2;
  const scale = SONIFY_SCALES.includes(options.scale) ? options.scale : 'pentatonic';
  const quantize = options.quantize !== false && scale !== 'off';

  let midi;
  if (!quantize) {
    midi = rootMidi + x * octaves * 12;
  } else {
    const intervals = SCALE_INTERVALS[scale];
    const totalNotes = intervals.length * octaves;
    const step = Math.min(totalNotes, Math.round(x * totalNotes));
    const oct = Math.floor(step / intervals.length);
    const deg = step % intervals.length;
    midi = rootMidi + oct * 12 + intervals[deg];
  }
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * Sends a 3-byte MIDI Control Change message `[0xB0 | ch, cc, value]` to a WebMIDI output port.
 * Returns the transmitted `Uint8Array`, or `null` when the output is unavailable.
 */
export function sendMidiCc(output, channel, cc, value, { normalized = false } = {}) {
  if (!output || typeof output.send !== 'function') return null;
  if (!Number.isFinite(channel) || !Number.isFinite(cc) || !Number.isFinite(value)) return null;
  const ch = Math.max(0, Math.min(15, Math.round(channel))) & 0x0f;
  const ccNum = Math.max(0, Math.min(127, Math.round(cc))) & 0x7f;
  const rawVal = normalized ? clamp01(value) * 127 : value;
  const valByte = Math.max(0, Math.min(127, Math.round(rawVal))) & 0x7f;
  const msg = new Uint8Array([0xb0 | ch, ccNum, valByte]);
  output.send(msg);
  return msg;
}

/**
 * Dual-oscillator filtered ambient synth driven by 3D depth features, with optional WebMIDI CC out.
 * Smooth gain ramps eliminate clicks on start, stop, and real-time modulation.
 */
export function createRoomSonifier(options = {}) {
  const AudioContextCtor = options.AudioContextCtor ?? globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null;
  const config = {
    scale: SONIFY_SCALES.includes(options.scale) ? options.scale : 'pentatonic',
    quantize: options.quantize !== false,
    rootMidi: Number.isFinite(options.rootMidi) ? options.rootMidi : 48,
    octaves: Number.isFinite(options.octaves) ? options.octaves : 2,
    volume: Number.isFinite(options.volume) ? clamp01(options.volume) : 0.35,
    muted: Boolean(options.muted),
    fadeSec: Number.isFinite(options.fadeSec) && options.fadeSec >= 0 ? options.fadeSec : 0.05,
    midiChannel: Number.isFinite(options.midiChannel) ? options.midiChannel : 0,
    ccEnergy: Number.isFinite(options.ccEnergy) ? options.ccEnergy : 1,
    ccPitch: Number.isFinite(options.ccPitch) ? options.ccPitch : 74,
    ccDensity: Number.isFinite(options.ccDensity) ? options.ccDensity : 71,
  };

  let running = false;
  let context = null;
  let oscA = null;
  let oscB = null;
  let lfo = null;
  let lfoGain = null;
  let filter = null;
  let master = null;
  let stopTimer = null;
  let midiOutput = options.midiOutput ?? null;
  let lastFrequency = quantizeFrequency(0.5, config);
  let lastGain = 0;

  function teardownNodes() {
    for (const node of [oscA, oscB, lfo]) {
      if (!node) continue;
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    for (const node of [lfoGain, filter, master]) {
      if (!node) continue;
      try { node.disconnect(); } catch {}
    }
    oscA = null;
    oscB = null;
    lfo = null;
    lfoGain = null;
    filter = null;
    master = null;
    if (context) {
      try { Promise.resolve(context.close?.()).catch(() => {}); } catch {}
      context = null;
    }
  }

  async function start() {
    if (stopTimer !== null) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (running) return { ok: true, error: null };
    if (typeof AudioContextCtor !== 'function') {
      return { ok: false, error: 'WebAudio AudioContext is unavailable in this browser context' };
    }

    try {
      context = new AudioContextCtor();
      if (context.state === 'suspended' && typeof context.resume === 'function') {
        await context.resume();
      }
      const now = context.currentTime ?? 0;

      oscA = context.createOscillator();
      oscA.type = 'triangle';
      oscA.frequency.setValueAtTime(lastFrequency, now);

      oscB = context.createOscillator();
      oscB.type = 'sine';
      // Fifth harmonic above the fundamental for warm ambient overtone spacing.
      oscB.frequency.setValueAtTime(lastFrequency * 1.498307, now);

      lfo = context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(0.35, now);

      lfoGain = context.createGain();
      lfoGain.gain.setValueAtTime(140, now);

      filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(600, now);
      filter.Q.setValueAtTime(2.2, now);

      master = context.createGain();
      master.gain.setValueAtTime(0, now);

      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(master);
      master.connect(context.destination);

      oscA.start(now);
      oscB.start(now);
      lfo.start(now);

      running = true;
      lastGain = 0;
      return { ok: true, error: null };
    } catch (err) {
      teardownNodes();
      running = false;
      return { ok: false, error: err?.message || 'Unable to start room sonifier' };
    }
  }

  function stop({ immediate = false } = {}) {
    if (stopTimer !== null) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (!running && !context) return;
    running = false;
    lastGain = 0;

    if (immediate || !context || !master || config.fadeSec <= 0) {
      teardownNodes();
      return;
    }

    const now = context.currentTime ?? 0;
    try {
      master.gain.cancelScheduledValues?.(now);
      master.gain.setValueAtTime(master.gain.value ?? 0, now);
      master.gain.linearRampToValueAtTime(0, now + config.fadeSec);
    } catch {}
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (!running) teardownNodes();
    }, Math.ceil(config.fadeSec * 1000) + 15);
  }

  function update(features) {
    if (!features || typeof features !== 'object') return;
    const energy = clamp01(Number.isFinite(features.energy) ? features.energy : 0);
    const centroidY = clamp01(Number.isFinite(features.centroidY) ? features.centroidY : 0.5);
    const density = clamp01(Number.isFinite(features.density) ? features.density : 0);

    const freq = quantizeFrequency(centroidY, config);
    lastFrequency = freq;
    const targetGain = config.muted ? 0 : energy * config.volume;
    lastGain = targetGain;

    if (running && context && oscA && oscB && filter && master) {
      const now = context.currentTime ?? 0;
      const tau = 0.045;
      oscA.frequency.setTargetAtTime(freq, now, tau);
      oscB.frequency.setTargetAtTime(freq * 1.498307, now, tau);
      if (oscB.detune) oscB.detune.setTargetAtTime((density - 0.5) * 18, now, tau);
      const cutoff = 220 + (0.35 * density + 0.65 * energy) * 3400;
      filter.frequency.setTargetAtTime(cutoff, now, tau);
      if (lfo) lfo.frequency.setTargetAtTime(0.25 + energy * 4.5, now, tau);
      master.gain.setTargetAtTime(targetGain, now, tau);
    }

    if (midiOutput) {
      sendMidiCc(midiOutput, config.midiChannel, config.ccEnergy, energy, { normalized: true });
      sendMidiCc(midiOutput, config.midiChannel, config.ccPitch, centroidY, { normalized: true });
      sendMidiCc(midiOutput, config.midiChannel, config.ccDensity, density, { normalized: true });
    }
  }

  function setOptions(patch = {}) {
    if (patch.scale !== undefined && SONIFY_SCALES.includes(patch.scale)) config.scale = patch.scale;
    if (patch.quantize !== undefined) config.quantize = Boolean(patch.quantize);
    if (Number.isFinite(patch.rootMidi)) config.rootMidi = Math.max(24, Math.min(84, Math.round(patch.rootMidi)));
    if (Number.isFinite(patch.octaves)) config.octaves = Math.max(1, Math.min(4, Math.round(patch.octaves)));
    if (Number.isFinite(patch.volume)) config.volume = clamp01(patch.volume);
    if (patch.muted !== undefined) config.muted = Boolean(patch.muted);
    if (Number.isFinite(patch.midiChannel)) config.midiChannel = Math.max(0, Math.min(15, Math.round(patch.midiChannel)));
  }

  function setMidiOutput(output, midiOptions = {}) {
    midiOutput = output ?? null;
    if (Number.isFinite(midiOptions.channel)) config.midiChannel = Math.max(0, Math.min(15, Math.round(midiOptions.channel)));
    if (Number.isFinite(midiOptions.ccEnergy)) config.ccEnergy = midiOptions.ccEnergy;
    if (Number.isFinite(midiOptions.ccPitch)) config.ccPitch = midiOptions.ccPitch;
    if (Number.isFinite(midiOptions.ccDensity)) config.ccDensity = midiOptions.ccDensity;
  }

  function status() {
    return {
      running,
      scale: config.scale,
      quantize: config.quantize,
      rootMidi: config.rootMidi,
      volume: config.volume,
      muted: config.muted,
      frequency: lastFrequency,
      gain: lastGain,
      midiConnected: Boolean(midiOutput),
    };
  }

  return { start, stop, update, setOptions, setMidiOutput, status };
}
