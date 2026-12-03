// WebMIDI live performance bindings (MIDI Learn for CC and notes) and
// 100 Hz deterministic CC curve recording matching web/audio-source.js's signalAt contract.

import { snapScalar } from './format.js';
import { signalAt } from './audio-source.js';

export const MIDI_CURVE_RATE = 100;
export const MIDI_CURVE_VERSION = 1;
export const MIDI_MAX_DURATION_SEC = 600;

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Parses raw WebMIDI message bytes into CC, Note-On, or Note-Off, or null if unsupported. */
export function parseMidiMessage(data) {
  if (!data || typeof data.length !== 'number' || data.length < 2) return null;
  const status = Number(data[0]) & 0xff;
  if (status < 0x80 || status >= 0xf0) return null;
  const kind = status & 0xf0;
  const channel = status & 0x0f;
  const number = Number(data[1]) & 0x7f;
  const value = data.length >= 3 ? (Number(data[2]) & 0x7f) : 0;

  if (kind === 0xb0) {
    return { type: 'cc', channel, number, value, normalized: value / 127 };
  }
  if (kind === 0x90) {
    return {
      type: value > 0 ? 'noteon' : 'noteoff',
      channel,
      number,
      value,
      normalized: value / 127,
    };
  }
  if (kind === 0x80) {
    return { type: 'noteoff', channel, number, value, normalized: value / 127 };
  }
  return null;
}

/** Stable lookup key for a channel + CC or note binding. */
export function bindingKey(type, channel, number) {
  return `${type}:${channel}:${number}`;
}

/** Maps a 7-bit MIDI CC value (0..127) onto a scalar registry spec `{ min, max, step }`. */
export function mapCcToParam(ccValue, spec) {
  if (!spec || !Number.isFinite(spec.min) || !Number.isFinite(spec.max)) {
    throw new Error('MIDI parameter spec needs finite min and max');
  }
  const n = Number.isFinite(ccValue) ? Math.min(127, Math.max(0, ccValue)) / 127 : 0;
  const raw = spec.min + (spec.max - spec.min) * n;
  if (Number.isFinite(spec.step) && spec.step > 0) {
    return snapScalar(spec, raw);
  }
  return Math.min(spec.max, Math.max(spec.min, raw));
}

/**
 * Builds a deterministic 100 Hz control curve (`{ kind, rate, duration, values }`)
 * compatible with `signalAt` in web/audio-source.js from timestamped normalized events.
 */
export function buildMidiCurve(events, duration, { rate = MIDI_CURVE_RATE, initialValue = 0 } = {}) {
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) {
    throw new Error('MIDI curve rate must be between 1 and 1000 Hz');
  }
  if (!Number.isFinite(duration) || duration <= 0 || duration > MIDI_MAX_DURATION_SEC) {
    throw new Error(`MIDI curve duration must be positive and at most ${MIDI_MAX_DURATION_SEC}s`);
  }
  const count = Math.ceil(duration * rate);
  const values = new Float32Array(count + 1);
  const sorted = (Array.isArray(events) ? events : [])
    .filter((e) => e && Number.isFinite(e.t) && Number.isFinite(e.value))
    .map((e, order) => ({ t: Math.max(0, e.t), value: clamp01(e.value), order }))
    .sort((a, b) => (a.t - b.t) || (a.order - b.order));

  let current = clamp01(initialValue);
  let cursor = 0;
  for (let i = 0; i <= count; i++) {
    const t = i / rate;
    while (cursor < sorted.length && sorted[cursor].t <= t + 1e-9) {
      current = sorted[cursor].value;
      cursor++;
    }
    values[i] = current;
  }

  return {
    kind: 'midi-curve',
    rate,
    duration,
    values,
  };
}

/** Evaluates a recorded MIDI curve at `second` using the same contract as web/audio-source.js. */
export function midiCurveAt(curve, second) {
  return signalAt(curve, second);
}

/** Serializes a map of recorded 100 Hz MIDI curves into compact RLE JSON-safe project data. */
export function serializeMidiCurves(curves) {
  const tracks = {};
  let rate = MIDI_CURVE_RATE;
  if (curves && typeof curves === 'object') {
    for (const [paramId, curve] of Object.entries(curves)) {
      if (!curve || !curve.values || !Number.isFinite(curve.duration) || curve.duration <= 0) continue;
      rate = Number.isFinite(curve.rate) && curve.rate > 0 ? curve.rate : MIDI_CURVE_RATE;
      const runs = [];
      const src = curve.values;
      for (let i = 0; i < src.length; i++) {
        const q = Math.round(clamp01(src[i]) * 10000) / 10000;
        const last = runs[runs.length - 1];
        if (last && last[0] === q) last[1] += 1;
        else runs.push([q, 1]);
      }
      tracks[paramId] = {
        duration: Number(curve.duration.toFixed(6)),
        runs,
      };
    }
  }
  return { version: MIDI_CURVE_VERSION, rate, tracks };
}

/** Validates and restores serialized MIDI curves back into `signalAt`-compatible Float32Arrays. */
export function deserializeMidiCurves(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('MIDI curves data must be an object');
  }
  if (data.version !== MIDI_CURVE_VERSION) {
    throw new Error(`MIDI curves version ${JSON.stringify(data.version)} is not supported (expected ${MIDI_CURVE_VERSION})`);
  }
  if (!Number.isFinite(data.rate) || data.rate <= 0 || data.rate > 1000) {
    throw new Error('MIDI curves rate must be a finite number from 1 to 1000');
  }
  if (!data.tracks || typeof data.tracks !== 'object' || Array.isArray(data.tracks)) {
    throw new Error('MIDI curves must carry a tracks map');
  }

  const out = {};
  for (const [paramId, track] of Object.entries(data.tracks)) {
    if (!paramId || typeof paramId !== 'string') throw new Error('MIDI curve track needs a parameter id');
    if (!track || typeof track !== 'object' || !Array.isArray(track.runs)) {
      throw new Error(`MIDI curve track ${paramId} needs a runs array`);
    }
    if (!Number.isFinite(track.duration) || track.duration <= 0 || track.duration > MIDI_MAX_DURATION_SEC) {
      throw new Error(`MIDI curve track ${paramId} duration is out of range`);
    }
    const expectedLen = Math.ceil(track.duration * data.rate) + 1;
    const values = new Float32Array(expectedLen);
    let offset = 0;
    for (const run of track.runs) {
      if (!Array.isArray(run) || run.length !== 2) {
        throw new Error(`MIDI curve track ${paramId} has a malformed run`);
      }
      const [val, count] = run;
      if (!Number.isFinite(val) || val < 0 || val > 1 || !Number.isInteger(count) || count <= 0) {
        throw new Error(`MIDI curve track ${paramId} has an out-of-range run`);
      }
      if (offset + count > expectedLen) {
        throw new Error(`MIDI curve track ${paramId} sample count exceeds its duration`);
      }
      values.fill(val, offset, offset + count);
      offset += count;
    }
    if (offset !== expectedLen) {
      throw new Error(`MIDI curve track ${paramId} has ${offset} samples, expected ${expectedLen}`);
    }
    out[paramId] = {
      kind: 'midi-curve',
      rate: data.rate,
      duration: track.duration,
      values,
    };
  }
  return out;
}

/** Records live CC performance events and bakes deterministic 100 Hz curves on stop. */
export function createMidiCurveRecorder({ rate = MIDI_CURVE_RATE } = {}) {
  let recording = false;
  let startSec = 0;
  let tracks = new Map();

  function start(tSec = 0) {
    recording = true;
    startSec = Number.isFinite(tSec) ? tSec : 0;
    tracks = new Map();
  }

  function recordEvent(tSec, paramId, normalizedValue, initialValue = 0) {
    if (!recording || !paramId || !Number.isFinite(tSec) || !Number.isFinite(normalizedValue)) return false;
    const rel = Math.max(0, tSec - startSec);
    if (!tracks.has(paramId)) {
      tracks.set(paramId, { initialValue: clamp01(initialValue), events: [] });
    }
    tracks.get(paramId).events.push({ t: rel, value: clamp01(normalizedValue) });
    return true;
  }

  function stop(endSec) {
    recording = false;
    const out = {};
    let maxT = 0;
    for (const { events } of tracks.values()) {
      for (const e of events) if (e.t > maxT) maxT = e.t;
    }
    const fallbackDuration = Math.max(1 / rate, maxT + 1 / rate);
    const duration = Number.isFinite(endSec) && endSec > startSec
      ? Math.min(MIDI_MAX_DURATION_SEC, Math.max(1 / rate, endSec - startSec))
      : Math.min(MIDI_MAX_DURATION_SEC, fallbackDuration);
    for (const [paramId, entry] of tracks.entries()) {
      out[paramId] = buildMidiCurve(entry.events, duration, { rate, initialValue: entry.initialValue });
    }
    return out;
  }

  function clear() {
    recording = false;
    tracks = new Map();
  }

  return {
    start,
    recordEvent,
    stop,
    clear,
    isRecording: () => recording,
  };
}

/**
 * WebMIDI performance manager supporting MIDI Learn, CC scalar mappings,
 * Note momentary overrides / preset snaps, and deterministic 100 Hz curve recording.
 */
export function createMidiManager({
  requestMIDIAccess = () => (typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function'
    ? navigator.requestMIDIAccess()
    : null),
  onParamChange = null,
  onPresetTrigger = null,
  onBindingsChange = null,
  onStatus = null,
  getCurrentTime = () => performance.now() / 1000,
} = {}) {
  let access = null;
  let connected = false;
  let available = typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  let errorMessage = '';
  let learning = null;
  const bindings = new Map();
  const activeInputs = new Set();
  const recorder = createMidiCurveRecorder();
  let lastCurves = {};

  const notifyBindings = () => {
    if (typeof onBindingsChange === 'function') onBindingsChange(getBindings());
  };
  const notifyStatus = () => {
    if (typeof onStatus === 'function') onStatus(status());
  };

  function getBindings() {
    return [...bindings.entries()].map(([key, b]) => ({ key, ...b }));
  }

  function bindCc({ channel, cc, id, min, max, step = 0, label = id }) {
    const key = bindingKey('cc', channel & 0x0f, cc & 0x7f);
    const entry = {
      type: 'cc',
      channel: channel & 0x0f,
      number: cc & 0x7f,
      id,
      min,
      max,
      step,
      label: label ?? id,
    };
    bindings.set(key, entry);
    notifyBindings();
    return { key, ...entry };
  }

  function bindNote({
    channel,
    note,
    kind = 'momentary',
    id = null,
    activeValue = 1,
    restValue = 0,
    presetName = null,
    label = null,
  }) {
    const key = bindingKey('note', channel & 0x0f, note & 0x7f);
    const entry = kind === 'preset'
      ? {
          type: 'note',
          kind: 'preset',
          channel: channel & 0x0f,
          number: note & 0x7f,
          presetName,
          label: label ?? presetName ?? `Note ${note}`,
        }
      : {
          type: 'note',
          kind: 'momentary',
          channel: channel & 0x0f,
          number: note & 0x7f,
          id,
          activeValue,
          restValue,
          label: label ?? id ?? `Note ${note}`,
        };
    bindings.set(key, entry);
    notifyBindings();
    return { key, ...entry };
  }

  function unbind(key) {
    const removed = bindings.delete(key);
    if (removed) notifyBindings();
    return removed;
  }

  function startLearn(target) {
    if (!target || typeof target !== 'object') return false;
    learning = { ...target };
    notifyStatus();
    return true;
  }

  function cancelLearn() {
    if (!learning) return;
    learning = null;
    notifyStatus();
  }

  function handleMessage(data, tSec = getCurrentTime()) {
    const msg = parseMidiMessage(data);
    if (!msg) return null;

    if (learning) {
      if (msg.type === 'cc' && (!learning.kind || learning.kind === 'cc')) {
        const bound = bindCc({
          channel: msg.channel,
          cc: msg.number,
          id: learning.id,
          min: learning.min,
          max: learning.max,
          step: learning.step,
          label: learning.label,
        });
        learning = null;
        notifyStatus();
        return { learned: bound, message: msg };
      }
      if (msg.type === 'noteon' && (learning.kind === 'momentary' || learning.kind === 'preset')) {
        const bound = bindNote({
          channel: msg.channel,
          note: msg.number,
          kind: learning.kind,
          id: learning.id,
          activeValue: learning.activeValue,
          restValue: learning.restValue,
          presetName: learning.presetName,
          label: learning.label,
        });
        learning = null;
        notifyStatus();
        return { learned: bound, message: msg };
      }
    }

    if (msg.type === 'cc') {
      const binding = bindings.get(bindingKey('cc', msg.channel, msg.number));
      if (!binding) return { handled: false, message: msg };
      const value = mapCcToParam(msg.value, binding);
      if (typeof onParamChange === 'function') onParamChange(binding.id, value, binding);
      if (recorder.isRecording()) recorder.recordEvent(tSec, binding.id, msg.normalized);
      return { handled: true, binding, value, message: msg };
    }

    if (msg.type === 'noteon' || msg.type === 'noteoff') {
      const binding = bindings.get(bindingKey('note', msg.channel, msg.number));
      if (!binding) return { handled: false, message: msg };
      if (binding.kind === 'preset') {
        if (msg.type === 'noteon' && typeof onPresetTrigger === 'function') {
          onPresetTrigger(binding.presetName, binding);
          return { handled: true, binding, message: msg };
        }
        return { handled: false, message: msg };
      }
      const value = msg.type === 'noteon' ? binding.activeValue : binding.restValue;
      if (typeof onParamChange === 'function') onParamChange(binding.id, value, binding);
      return { handled: true, binding, value, message: msg };
    }

    return null;
  }

  const attachInputs = () => {
    for (const input of activeInputs) {
      input.onmidimessage = null;
    }
    activeInputs.clear();
    if (!access || !access.inputs) return;
    for (const input of access.inputs.values()) {
      input.onmidimessage = (ev) => handleMessage(ev.data);
      activeInputs.add(input);
    }
  };

  async function connect() {
    errorMessage = '';
    let pending;
    try {
      pending = requestMIDIAccess();
    } catch (err) {
      available = false;
      connected = false;
      errorMessage = err?.message ?? 'WebMIDI unavailable';
      notifyStatus();
      return false;
    }
    if (!pending) {
      available = false;
      connected = false;
      errorMessage = 'WebMIDI unavailable';
      notifyStatus();
      return false;
    }
    try {
      access = await pending;
      available = true;
      connected = true;
      attachInputs();
      access.onstatechange = () => {
        attachInputs();
        notifyStatus();
      };
      notifyStatus();
      return true;
    } catch (err) {
      connected = false;
      errorMessage = err?.message ?? 'MIDI permission denied';
      notifyStatus();
      return false;
    }
  }

  function disconnect() {
    for (const input of activeInputs) input.onmidimessage = null;
    activeInputs.clear();
    if (access) {
      access.onstatechange = null;
      access = null;
    }
    connected = false;
    learning = null;
    notifyStatus();
  }

  function startRecording(tSec = getCurrentTime()) {
    recorder.start(tSec);
    notifyStatus();
  }

  function stopRecording(tSec = getCurrentTime()) {
    lastCurves = recorder.stop(tSec);
    notifyStatus();
    return lastCurves;
  }

  function status() {
    return {
      available,
      connected,
      inputCount: activeInputs.size,
      learning: learning ? { ...learning } : null,
      recording: recorder.isRecording(),
      bindingCount: bindings.size,
      error: errorMessage,
    };
  }

  return {
    connect,
    disconnect,
    startLearn,
    cancelLearn,
    learningTarget: () => (learning ? { ...learning } : null),
    bindCc,
    bindNote,
    unbind,
    getBindings,
    handleMessage,
    startRecording,
    stopRecording,
    isRecording: () => recorder.isRecording(),
    getCurves: () => lastCurves,
    status,
  };
}
