// Real-time microphone / system loopback analyser producing { sub, low, mid, high, onset } levels.

const ZERO_LEVELS = Object.freeze({ sub: 0, low: 0, mid: 0, high: 0, onset: 0 });

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Converts AnalyserNode dB frequency bins into normalized 0..1 band energies and spectral-flux onset.
 * Frequency splits match `web/audio-bands.js`: sub <80Hz, low 80-250Hz, mid 250-2500Hz, high >2500Hz.
 */
export function computeLiveBands(freqDb, prevFreqDb, sampleRate, fftSize, options = {}) {
  if (!freqDb || freqDb.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(fftSize) || fftSize <= 0) {
    return { sub: 0, low: 0, mid: 0, high: 0, onset: 0 };
  }
  const floorDb = Number.isFinite(options.floor) ? options.floor : -60;
  const ceilingDb = Number.isFinite(options.ceiling) ? options.ceiling : -6;
  const gainDb = Number.isFinite(options.gain) ? options.gain : 0;
  const onsetScale = Number.isFinite(options.onsetScale) && options.onsetScale > 0 ? options.onsetScale : 12;
  const spanDb = Math.max(1, ceilingDb - floorDb);
  const binHz = sampleRate / fftSize;

  let subP = 0, subN = 0;
  let lowP = 0, lowN = 0;
  let midP = 0, midN = 0;
  let hiP = 0, hiN = 0;
  let flux = 0;

  for (let k = 1; k < freqDb.length; k++) {
    const raw = freqDb[k];
    const db = Number.isFinite(raw) ? raw + gainDb : -120;
    const norm = clamp01((db - floorDb) / spanDb);
    const hz = k * binHz;
    if (hz < 80) { subP += norm * norm; subN++; }
    else if (hz < 250) { lowP += norm * norm; lowN++; }
    else if (hz < 2500) { midP += norm * norm; midN++; }
    else { hiP += norm * norm; hiN++; }

    if (prevFreqDb && k < prevFreqDb.length) {
      const prevRaw = prevFreqDb[k];
      const prevDb = Number.isFinite(prevRaw) ? prevRaw + gainDb : -120;
      const prevNorm = clamp01((prevDb - floorDb) / spanDb);
      const diff = norm - prevNorm;
      if (diff > 0) flux += diff;
    }
  }

  return {
    sub: subN ? clamp01(Math.sqrt(subP / subN)) : 0,
    low: lowN ? clamp01(Math.sqrt(lowP / lowN)) : 0,
    mid: midN ? clamp01(Math.sqrt(midP / midN)) : 0,
    high: hiN ? clamp01(Math.sqrt(hiP / hiN)) : 0,
    onset: clamp01(flux / onsetScale),
  };
}

/**
 * Live WebAudio microphone / loopback analyser for `/record` and `/edit`.
 * Never routes microphone input to `context.destination`, preventing acoustic feedback.
 */
export function createLiveAudioAnalyser(options = {}) {
  const fftSize = options.fftSize ?? 2048;
  const smoothingTimeConstant = options.smoothingTimeConstant ?? 0.45;
  const mediaDevices = options.mediaDevices ?? globalThis.navigator?.mediaDevices ?? null;
  const AudioContextCtor = options.AudioContextCtor ?? globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null;
  const onError = typeof options.onError === 'function' ? options.onError : () => {};

  const cond = {
    floor: Number.isFinite(options.floor) ? options.floor : -60,
    ceiling: Number.isFinite(options.ceiling) ? options.ceiling : -6,
    gain: Number.isFinite(options.gain) ? options.gain : 0,
    attack: Number.isFinite(options.attack) ? options.attack : 12,
    release: Number.isFinite(options.release) ? options.release : 140,
    onsetScale: Number.isFinite(options.onsetScale) ? options.onsetScale : 10,
  };

  let running = false;
  let lastError = null;
  let stream = null;
  let context = null;
  let source = null;
  let analyser = null;
  let freqBuf = null;
  let prevFreqBuf = null;
  let hasPrev = false;
  let lastReadMs = null;
  let deviceLabel = '';
  const env = { sub: 0, low: 0, mid: 0, high: 0, onset: 0 };

  function resetEnvelope() {
    env.sub = 0;
    env.low = 0;
    env.mid = 0;
    env.high = 0;
    env.onset = 0;
    hasPrev = false;
    lastReadMs = null;
  }

  function stop() {
    running = false;
    if (source) {
      try { source.disconnect(); } catch {}
      source = null;
    }
    if (analyser) {
      try { analyser.disconnect(); } catch {}
      analyser = null;
    }
    if (stream) {
      for (const track of stream.getTracks?.() ?? []) {
        try { track.stop(); } catch {}
      }
      stream = null;
    }
    if (context) {
      try { Promise.resolve(context.close?.()).catch(() => {}); } catch {}
      context = null;
    }
    freqBuf = null;
    prevFreqBuf = null;
    deviceLabel = '';
    resetEnvelope();
  }

  async function start(startOptions = {}) {
    stop();
    lastError = null;

    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      lastError = 'Microphone input is unavailable in this browser context';
      onError(lastError);
      return { ok: false, error: lastError };
    }
    if (typeof AudioContextCtor !== 'function') {
      lastError = 'WebAudio AudioContext is unavailable in this browser context';
      onError(lastError);
      return { ok: false, error: lastError };
    }

    const audioConstraint = startOptions.deviceId
      ? {
          deviceId: { exact: startOptions.deviceId },
          echoCancellation: startOptions.echoCancellation ?? false,
          noiseSuppression: startOptions.noiseSuppression ?? false,
          autoGainControl: startOptions.autoGainControl ?? false,
        }
      : {
          echoCancellation: startOptions.echoCancellation ?? false,
          noiseSuppression: startOptions.noiseSuppression ?? false,
          autoGainControl: startOptions.autoGainControl ?? false,
        };

    try {
      stream = await mediaDevices.getUserMedia({ audio: audioConstraint });
      context = new AudioContextCtor();
      if (context.state === 'suspended' && typeof context.resume === 'function') {
        await context.resume();
      }
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = fftSize;
      analyser.smoothingTimeConstant = smoothingTimeConstant;
      source.connect(analyser);

      const bins = analyser.frequencyBinCount;
      freqBuf = new Float32Array(bins);
      prevFreqBuf = new Float32Array(bins);
      const track = stream.getAudioTracks?.()[0] ?? stream.getTracks?.()[0];
      deviceLabel = track?.label ?? '';
      resetEnvelope();
      running = true;
      return { ok: true, error: null, deviceLabel };
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Microphone permission was denied'
        : err?.name === 'NotFoundError'
          ? 'No microphone or audio input device was found'
          : (err?.message || 'Unable to start live audio input');
      stop();
      lastError = msg;
      onError(msg);
      return { ok: false, error: msg };
    }
  }

  function smooth(current, target, dtSec, attackMs, releaseMs) {
    const ms = target > current ? attackMs : releaseMs;
    if (ms <= 0 || dtSec <= 0) return target;
    const keep = Math.exp(-dtSec / (ms / 1000));
    return target + keep * (current - target);
  }

  function read(nowMs = Date.now()) {
    if (!running || !analyser || !freqBuf || !context) return { ...ZERO_LEVELS };
    analyser.getFloatFrequencyData(freqBuf);
    const instant = computeLiveBands(
      freqBuf,
      hasPrev ? prevFreqBuf : null,
      context.sampleRate || 48000,
      analyser.fftSize || fftSize,
      cond,
    );
    prevFreqBuf.set(freqBuf);
    hasPrev = true;

    const dtSec = lastReadMs === null ? 0.016 : Math.max(0, Math.min(0.25, (nowMs - lastReadMs) / 1000));
    lastReadMs = nowMs;

    env.sub = smooth(env.sub, instant.sub, dtSec, cond.attack, cond.release);
    env.low = smooth(env.low, instant.low, dtSec, cond.attack, cond.release);
    env.mid = smooth(env.mid, instant.mid, dtSec, cond.attack, cond.release);
    env.high = smooth(env.high, instant.high, dtSec, cond.attack, cond.release);
    // Onset keeps an instant attack and crisp 45ms decay for punchy beat response.
    env.onset = smooth(env.onset, instant.onset, dtSec, 0, 45);

    return {
      sub: env.sub,
      low: env.low,
      mid: env.mid,
      high: env.high,
      onset: env.onset,
    };
  }

  function setConditioning(patch = {}) {
    if (Number.isFinite(patch.floor)) cond.floor = Math.max(-96, Math.min(-1, patch.floor));
    if (Number.isFinite(patch.ceiling)) cond.ceiling = Math.max(cond.floor + 1, Math.min(0, patch.ceiling));
    if (Number.isFinite(patch.gain)) cond.gain = Math.max(-24, Math.min(48, patch.gain));
    if (Number.isFinite(patch.attack)) cond.attack = Math.max(0, Math.min(2000, patch.attack));
    if (Number.isFinite(patch.release)) cond.release = Math.max(0, Math.min(2000, patch.release));
    if (Number.isFinite(patch.onsetScale) && patch.onsetScale > 0) cond.onsetScale = patch.onsetScale;
  }

  function status() {
    return {
      running,
      error: lastError,
      sampleRate: context?.sampleRate ?? null,
      fftSize: analyser?.fftSize ?? fftSize,
      deviceLabel,
    };
  }

  async function listDevices() {
    if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') return [];
    try {
      const devices = await mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((d) => ({ deviceId: d.deviceId, label: d.label || 'Audio input' }));
    } catch {
      return [];
    }
  }

  return { start, stop, read, setConditioning, status, listDevices };
}
