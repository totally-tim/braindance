// Multi-band frequency envelopes, spectral-flux onset detection, and multi-target parameter mapping.

import { AUDIO_RATE, defaultConditioning, signalAt } from './audio-source.js';

const FEATURE_RATE = 100;
const PARAM_RE = /^[a-z][a-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;

export const AUDIO_BAND_NAMES = Object.freeze(['sub', 'low', 'mid', 'high', 'onset']);
export const MAPPING_CURVES = Object.freeze(['linear', 'exp', 'log', 'step']);

const ONSET_N = 1 << 9;
const ONSET_HALF = ONSET_N >> 1;
const ONSET_WINDOW = Float64Array.from(
  { length: ONSET_N },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / ONSET_N),
);
const ONSET_BITREV = (() => {
  const rev = new Uint16Array(ONSET_N);
  for (let i = 1, j = 0; i < ONSET_N; i++) {
    let bit = ONSET_N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    rev[i] = j;
  }
  return rev;
})();
const ONSET_COS = new Float64Array(ONSET_N);
const ONSET_SIN = new Float64Array(ONSET_N);
for (let size = 2; size <= ONSET_N; size *= 2) {
  const half = size >> 1;
  for (let j = 0; j < half; j++) {
    const angle = (-2 * Math.PI * j) / size;
    ONSET_COS[half + j] = Math.cos(angle);
    ONSET_SIN[half + j] = Math.sin(angle);
  }
}

function bounded(value, lo, hi, name) {
  if (!Number.isFinite(value) || value < lo || value > hi) {
    throw new Error(`audio ${name} must be a number from ${lo} to ${hi}`);
  }
  return value;
}

function resolveConditioning(settings) {
  const base = defaultConditioning();
  const src = settings === undefined || settings === null ? base : { ...base, ...settings };
  if (typeof src !== 'object' || Array.isArray(src)) {
    throw new Error('audio needs conditioning settings');
  }
  const result = {};
  for (const name of ['low', 'mid', 'high']) result[name] = bounded(src[name], -60, 24, name);
  result.gain = bounded(src.gain, -24, 48, 'gain');
  result.floor = bounded(src.floor, -96, -1, 'floor');
  result.ceiling = bounded(src.ceiling, -95, 0, 'ceiling');
  if (result.ceiling <= result.floor) throw new Error('audio ceiling must be above its threshold');
  for (const name of ['attack', 'release']) result[name] = bounded(src[name], 0, 2000, name);
  return result;
}

/** Second-order Butterworth biquad coefficients for Direct Form II Transposed filtering. */
function makeBiquad(kind, cutoffHz, sampleRate) {
  const fc = Math.max(1, Math.min(sampleRate * 0.45, cutoffHz));
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / Math.SQRT2;
  const a0 = 1 + alpha;
  if (kind === 'lp') {
    const b0 = ((1 - c) * 0.5) / a0;
    return { b0, b1: (1 - c) / a0, b2: b0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
  }
  const b0 = ((1 + c) * 0.5) / a0;
  return { b0, b1: -(1 + c) / a0, b2: b0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
}

function fftPower(re, im, powerOut, scale) {
  im.fill(0);
  for (let i = 1; i < ONSET_N; i++) {
    const j = ONSET_BITREV[i];
    if (i < j) {
      const tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
    }
  }
  for (let size = 2; size <= ONSET_N; size *= 2) {
    const half = size >> 1;
    for (let at = 0; at < ONSET_N; at += size) {
      for (let j = 0; j < half; j++) {
        const c = ONSET_COS[half + j];
        const s = ONSET_SIN[half + j];
        const x = at + j;
        const y = x + half;
        const ry = re[y];
        const iy = im[y];
        const a = ry * c - iy * s;
        const b = ry * s + iy * c;
        re[y] = re[x] - a;
        im[y] = im[x] - b;
        re[x] += a;
        im[x] += b;
      }
    }
  }
  for (let k = 1; k < ONSET_HALF; k++) {
    powerOut[k] += (re[k] * re[k] + im[k] * im[k]) * scale;
  }
}

function envelopeCurve(energy, frames, hop, channels, rate, duration, s) {
  const count = energy.length;
  const values = new Float32Array(count + 1);
  const floor = 10 ** (s.floor / 20);
  const ceiling = 10 ** (s.ceiling / 20);
  const gain = 10 ** (s.gain / 20);
  const span = ceiling - floor;
  let env = 0;
  for (let i = 0; i < count; i++) {
    const samples = Math.min(hop, frames - i * hop);
    const rms = Math.sqrt(energy[i] / Math.max(1, samples * channels)) * gain;
    const level = Math.min(1, Math.max(0, (rms - floor) / span));
    const ms = level > env ? s.attack : s.release;
    const keep = ms === 0 ? 0 : Math.exp(-samples / rate / (ms / 1000));
    env = level + keep * (env - level);
    values[i + 1] = env;
  }
  return { rate: FEATURE_RATE, duration, values };
}

/**
 * Deterministic 100 Hz multi-band and spectral-flux onset analysis over PCM samples.
 * Each returned band carries `{ rate, duration, values }` compatible with `signalAt`.
 */
export function analyseMultiBand(pcm, settings) {
  const s = resolveConditioning(settings);
  if (!pcm || !Array.isArray(pcm.samples) || pcm.samples.length === 0) {
    throw new Error('audio analysis requires PCM channel samples');
  }
  const rate = Number.isFinite(pcm.rate) && pcm.rate > 0 ? pcm.rate : AUDIO_RATE;
  const frames = pcm.samples[0]?.length ?? 0;
  const duration = Number.isFinite(pcm.duration) ? pcm.duration : frames / rate;
  if (frames === 0 || duration <= 0) {
    const empty = () => ({ rate: FEATURE_RATE, duration: 0, values: new Float32Array(1) });
    return {
      rate: FEATURE_RATE,
      duration: 0,
      sub: empty(),
      low: empty(),
      mid: empty(),
      high: empty(),
      onset: empty(),
    };
  }

  const hop = Math.max(1, Math.round(rate / FEATURE_RATE));
  const count = Math.ceil(frames / hop);
  const channels = pcm.samples.length;

  const subE = new Float64Array(count);
  const lowE = new Float64Array(count);
  const midE = new Float64Array(count);
  const highE = new Float64Array(count);

  const lp80 = makeBiquad('lp', 80, rate);
  const hp80 = makeBiquad('hp', 80, rate);
  const lp250 = makeBiquad('lp', 250, rate);
  const hp250 = makeBiquad('hp', 250, rate);
  const lp2500 = makeBiquad('lp', 2500, rate);
  const hp2500 = makeBiquad('hp', 2500, rate);

  for (const channel of pcm.samples) {
    let subZ1 = 0, subZ2 = 0;
    let lowH1 = 0, lowH2 = 0, lowL1 = 0, lowL2 = 0;
    let midH1 = 0, midH2 = 0, midL1 = 0, midL2 = 0;
    let hiZ1 = 0, hiZ2 = 0;

    for (let block = 0; block < count; block++) {
      const start = block * hop;
      const stop = Math.min(frames, start + hop);
      let sSum = 0, lSum = 0, mSum = 0, hSum = 0;
      for (let i = start; i < stop; i++) {
        const x = channel[i];

        const ySub = lp80.b0 * x + subZ1;
        subZ1 = lp80.b1 * x - lp80.a1 * ySub + subZ2;
        subZ2 = lp80.b2 * x - lp80.a2 * ySub;
        sSum += ySub * ySub;

        const lowHp = hp80.b0 * x + lowH1;
        lowH1 = hp80.b1 * x - hp80.a1 * lowHp + lowH2;
        lowH2 = hp80.b2 * x - hp80.a2 * lowHp;
        const yLow = lp250.b0 * lowHp + lowL1;
        lowL1 = lp250.b1 * lowHp - lp250.a1 * yLow + lowL2;
        lowL2 = lp250.b2 * lowHp - lp250.a2 * yLow;
        lSum += yLow * yLow;

        const midHp = hp250.b0 * x + midH1;
        midH1 = hp250.b1 * x - hp250.a1 * midHp + midH2;
        midH2 = hp250.b2 * x - hp250.a2 * midHp;
        const yMid = lp2500.b0 * midHp + midL1;
        midL1 = lp2500.b1 * midHp - lp2500.a1 * yMid + midL2;
        midL2 = lp2500.b2 * midHp - lp2500.a2 * yMid;
        mSum += yMid * yMid;

        const yHi = hp2500.b0 * x + hiZ1;
        hiZ1 = hp2500.b1 * x - hp2500.a1 * yHi + hiZ2;
        hiZ2 = hp2500.b2 * x - hp2500.a2 * yHi;
        hSum += yHi * yHi;
      }
      subE[block] += sSum;
      lowE[block] += lSum;
      midE[block] += mSum;
      highE[block] += hSum;
    }
  }

  // Half-wave rectified log-spectral flux per 100 Hz hop across summed channel powers.
  const rawFlux = new Float64Array(count);
  const re = new Float64Array(ONSET_N);
  const im = new Float64Array(ONSET_N);
  const power = new Float64Array(ONSET_HALF);
  const prevMag = new Float64Array(ONSET_HALF);
  const gain = 10 ** (s.gain / 20);
  const powerScale = (4 / ONSET_N) ** 2 / channels;
  const floorLinear = 10 ** (s.floor / 20);

  for (let block = 0; block < count; block++) {
    const start = block * hop;
    power.fill(0);
    for (const channel of pcm.samples) {
      for (let i = 0; i < ONSET_N; i++) {
        const idx = start + i;
        re[i] = idx < frames ? channel[idx] * ONSET_WINDOW[i] : 0;
      }
      fftPower(re, im, power, powerScale);
    }
    let flux = 0;
    for (let k = 1; k < ONSET_HALF; k++) {
      const amp = Math.sqrt(power[k]) * gain;
      const gated = amp > floorLinear ? amp : 0;
      const mag = Math.log1p(20 * gated);
      const diff = mag - prevMag[k];
      if (diff > 0) flux += diff;
      prevMag[k] = mag;
    }
    rawFlux[block] = flux;
  }

  // Adaptive local baseline suppresses steady sustain while preserving sharp transients.
  const excess = new Float64Array(count);
  const radius = 8;
  let peakExcess = 0;
  for (let i = 0; i < count; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(count - 1, i + radius);
    let mean = 0;
    for (let j = lo; j <= hi; j++) mean += rawFlux[j];
    mean /= (hi - lo + 1);
    const val = rawFlux[i] < 0.25 ? 0 : Math.max(0, rawFlux[i] - 1.35 * mean);
    excess[i] = val;
    if (val > peakExcess) peakExcess = val;
  }

  const onsetValues = new Float32Array(count + 1);
  const normDenom = Math.max(peakExcess, 3.0);
  const decayKeep = Math.exp(-(hop / rate) / 0.04);
  let onsetEnv = 0;
  for (let i = 0; i < count; i++) {
    const spike = Math.min(1, excess[i] / normDenom);
    onsetEnv = spike >= onsetEnv ? spike : spike + decayKeep * (onsetEnv - spike);
    onsetValues[i + 1] = onsetEnv;
  }

  return {
    rate: FEATURE_RATE,
    duration,
    sub: envelopeCurve(subE, frames, hop, channels, rate, duration, s),
    low: envelopeCurve(lowE, frames, hop, channels, rate, duration, s),
    mid: envelopeCurve(midE, frames, hop, channels, rate, duration, s),
    high: envelopeCurve(highE, frames, hop, channels, rate, duration, s),
    onset: { rate: FEATURE_RATE, duration, values: onsetValues },
  };
}

/**
 * Picks deterministic beat/transient timestamps (seconds) from an onset curve.
 * Accepts either a `{ rate, duration, values }` curve or a raw `Float32Array` at 100 Hz.
 */
export function detectOnsetTimes(onsetCurve, threshold = 0.35, minGapSec = 0.08) {
  if (!onsetCurve) return [];
  const isTyped = ArrayBuffer.isView(onsetCurve) || Array.isArray(onsetCurve);
  const values = isTyped ? onsetCurve : onsetCurve.values;
  const rate = isTyped ? FEATURE_RATE : (Number.isFinite(onsetCurve.rate) && onsetCurve.rate > 0 ? onsetCurve.rate : FEATURE_RATE);
  if (!values || values.length < 2) return [];

  const thr = Number.isFinite(threshold) ? Math.max(0, Math.min(1, threshold)) : 0.35;
  const gap = Number.isFinite(minGapSec) ? Math.max(0, minGapSec) : 0.08;
  const times = [];
  let lastTime = -Infinity;
  let lastVal = 0;

  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (v < thr) continue;
    const prev = values[i - 1];
    const next = i + 1 < values.length ? values[i + 1] : 0;
    if (v < prev || v < next) continue;
    // On a flat plateau, report the leading sample rather than every sample across the top.
    if (v === prev) continue;
    const sec = (i - 1) / rate;
    if (sec - lastTime < gap) {
      // If a sharper peak arrives immediately during the same transient attack, refine it.
      if (v > lastVal && sec - lastTime < 0.03 && times.length > 0) {
        times[times.length - 1] = sec;
        lastTime = sec;
        lastVal = v;
      }
      continue;
    }
    times.push(sec);
    lastTime = sec;
    lastVal = v;
  }
  return times;
}

/** Validates and normalizes an array of multi-band parameter mappings. */
export function checkMappings(list) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) {
    throw new Error('audio mappings must be an array');
  }
  return list.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`audio mapping[${idx}] must be an object`);
    }
    if (!AUDIO_BAND_NAMES.includes(item.band)) {
      throw new Error(`audio mapping[${idx}] band must be one of ${AUDIO_BAND_NAMES.join(', ')}`);
    }
    if (typeof item.param !== 'string' || !PARAM_RE.test(item.param)) {
      throw new Error(`audio mapping[${idx}] param must name an effect parameter (effect.param)`);
    }
    const clip = item.clip ?? null;
    if (clip !== null && (typeof clip !== 'string' || !clip.trim())) {
      throw new Error(`audio mapping[${idx}] clip must be a clip id or null for project post-chain`);
    }
    const depth = bounded(item.depth, -1e6, 1e6, `mapping[${idx}].depth`);
    const enabled = item.enabled === undefined ? true : Boolean(item.enabled);
    const curve = item.curve ?? 'linear';
    if (!MAPPING_CURVES.includes(curve)) {
      throw new Error(`audio mapping[${idx}] curve must be one of ${MAPPING_CURVES.join(', ')}`);
    }
    const threshold = item.threshold === undefined ? 0 : bounded(item.threshold, 0, 0.99, `mapping[${idx}].threshold`);
    return { band: item.band, clip, param: item.param, depth, enabled, curve, threshold };
  });
}

function readBandValue(bands, band, second) {
  if (!bands || typeof bands !== 'object') return 0;
  const entry = bands[band];
  if (typeof entry === 'number') {
    return Number.isFinite(entry) ? Math.min(1, Math.max(0, entry)) : 0;
  }
  if (entry && entry.values) {
    return signalAt(entry, second);
  }
  return 0;
}

function shapeSignal(raw, threshold, curve) {
  if (raw <= threshold) return 0;
  const x = Math.min(1, Math.max(0, (raw - threshold) / (1 - threshold)));
  if (curve === 'exp') return x * x;
  if (curve === 'log') return Math.sqrt(x);
  if (curve === 'step') return x >= 0.5 ? 1 : 0;
  return x;
}

/** Samples all five normalized band levels at `second` (or passes through a live snapshot). */
export function bandLevelsAt(bands, second = 0) {
  return {
    sub: readBandValue(bands, 'sub', second),
    low: readBandValue(bands, 'low', second),
    mid: readBandValue(bands, 'mid', second),
    high: readBandValue(bands, 'high', second),
    onset: readBandValue(bands, 'onset', second),
  };
}

/**
 * Evaluates all enabled mappings against offline multi-band curves or live band levels,
 * aggregating additive deltas per `(clip, param)` target across clips and project post-chain.
 */
export function evaluateMappings(bands, second, mappings) {
  if (!Array.isArray(mappings) || mappings.length === 0) return [];
  const byTarget = new Map();
  for (const m of mappings) {
    if (!m || m.enabled === false) continue;
    if (!AUDIO_BAND_NAMES.includes(m.band) || !Number.isFinite(m.depth)) continue;
    const clip = m.clip ?? null;
    const raw = readBandValue(bands, m.band, second);
    const shaped = shapeSignal(raw, m.threshold ?? 0, m.curve ?? 'linear');
    const delta = shaped * m.depth;
    const key = `${clip === null ? '' : clip}\0${m.param}`;
    let bucket = byTarget.get(key);
    if (!bucket) {
      bucket = { clip, param: m.param, delta: 0, sources: [] };
      byTarget.set(key, bucket);
    }
    bucket.delta += delta;
    bucket.sources.push({ band: m.band, signal: shaped, delta });
  }
  return [...byTarget.values()];
}
