import {
  EASE_IN_LINEAR,
  EASE_OUT_LINEAR,
  SEGMENT_POINT_CEILING,
  copyHandle,
  easeAt,
  foldRefusal,
  handleRefusal,
  keyBefore,
} from './curve.js';
import { clipSourceSecAt } from './clip-plan.js';

// C1 cubic Bezier handles with uniform x-spacing (x(u) = u), so they never fold.
// Slope at u=0 is y1/x1 and at u=1 is (1 - y2)/(1 - x2).
const RAMP_TO_HOLD_OUT = Object.freeze([[1 / 3, 2 / 3]]);
const RAMP_TO_HOLD_IN = Object.freeze([[2 / 3, 1]]);
const HOLD_TO_RAMP_OUT = Object.freeze([[1 / 3, 0]]);
const HOLD_TO_RAMP_IN = Object.freeze([[2 / 3, 1 / 3]]);

const normalizeHandle = (side, points, fallback, t) => {
  if (points === undefined) return copyHandle(fallback);
  const validShape = Array.isArray(points)
    && points.length >= 1
    && points.length <= SEGMENT_POINT_CEILING
    && points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
  if (!validShape) {
    throw new Error(
      `time remap key at ${t}s has ${side} handle ${JSON.stringify(points)}: `
      + `expected 1 to ${SEGMENT_POINT_CEILING} [x, y] pairs of finite numbers`,
    );
  }
  const why = handleRefusal(points, 0, 1);
  if (why) {
    throw new Error(`time remap key at ${t}s has ${side} handle with ${why}`);
  }
  return copyHandle(points);
};

/**
 * Validates and deep-copies a clip's time-remap keyframe list.
 * Each key maps clip-local program seconds `t` to take `sourceSec`.
 */
export function validateTimeRemap(keys, options = {}) {
  if (!Array.isArray(keys)) {
    throw new Error(`time remap must be an array of keyframes, got ${JSON.stringify(keys)}`);
  }
  const maxSourceSec = options?.sourceDurationSec;
  if (maxSourceSec !== undefined && maxSourceSec !== null
    && (typeof maxSourceSec !== 'number' || !Number.isFinite(maxSourceSec) || maxSourceSec < 0)) {
    throw new Error(`sourceDurationSec must be a non-negative finite number, got ${JSON.stringify(maxSourceSec)}`);
  }

  const normalized = [];
  for (let i = 0; i < keys.length; i++) {
    const raw = keys[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`time remap key #${i} must be an object, got ${JSON.stringify(raw)}`);
    }
    if (typeof raw.t !== 'number' || !Number.isFinite(raw.t) || raw.t < 0) {
      throw new Error(`time remap key #${i} has invalid program time t=${JSON.stringify(raw.t)}: expected finite >= 0`);
    }
    if (typeof raw.sourceSec !== 'number' || !Number.isFinite(raw.sourceSec) || raw.sourceSec < 0) {
      throw new Error(`time remap key at ${raw.t}s has invalid sourceSec=${JSON.stringify(raw.sourceSec)}: expected finite >= 0`);
    }
    if (maxSourceSec !== undefined && maxSourceSec !== null && raw.sourceSec > maxSourceSec) {
      throw new Error(`time remap key at ${raw.t}s requests sourceSec=${raw.sourceSec} past take length ${maxSourceSec}s`);
    }

    const key = {
      t: raw.t,
      sourceSec: raw.sourceSec,
      easeOut: normalizeHandle('easeOut', raw.easeOut, EASE_OUT_LINEAR, raw.t),
      easeIn: normalizeHandle('easeIn', raw.easeIn, EASE_IN_LINEAR, raw.t),
    };

    if (i > 0) {
      const prev = normalized[i - 1];
      if (key.t <= prev.t) {
        throw new Error(
          `time remap keys must have strictly ascending program times: key #${i} at ${key.t}s follows ${prev.t}s`,
        );
      }
      const why = foldRefusal(prev.easeOut, key.easeIn);
      if (why) {
        throw new Error(`time remap segment ${prev.t}s..${key.t}s has ${why}`);
      }
    }
    normalized.push(key);
  }
  return normalized;
}

/**
 * Maps a clip-local program second to a take source second.
 * Falls back identically to linear `clip.sourceStart + localProgramSec * clip.speed`
 * when `clip.timeRemap` is absent or empty.
 */
export function sourceTimeAt(clip, localProgramSec) {
  if (!clip || typeof clip !== 'object') {
    throw new Error('sourceTimeAt requires a clip object');
  }
  const keys = clip.timeRemap;
  if (!Array.isArray(keys) || keys.length === 0) {
    return clipSourceSecAt(clip, localProgramSec);
  }
  if (keys.length === 1) return keys[0].sourceSec;
  const i = keyBefore(keys, localProgramSec);
  if (i < 0) return keys[0].sourceSec;
  if (i >= keys.length - 1) return keys[keys.length - 1].sourceSec;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.t - a.t;
  if (span <= 0) return b.sourceSec;
  const u = (localProgramSec - a.t) / span;
  const eOut = a.easeOut ?? EASE_OUT_LINEAR;
  const eIn = b.easeIn ?? EASE_IN_LINEAR;
  return a.sourceSec + (b.sourceSec - a.sourceSec) * easeAt(eOut, eIn, u);
}

/** Instantaneous source-seconds per program-second slope at `localProgramSec`. */
export function timeRemapSpeedAt(clip, localProgramSec) {
  if (!clip || typeof clip !== 'object') {
    throw new Error('timeRemapSpeedAt requires a clip object');
  }
  const keys = clip.timeRemap;
  if (!Array.isArray(keys) || keys.length === 0) return clip.speed;
  if (keys.length === 1) return 0;
  if (localProgramSec < keys[0].t || localProgramSec > keys[keys.length - 1].t) return 0;
  const idx = keyBefore(keys, localProgramSec);
  const segIdx = idx >= keys.length - 1 ? keys.length - 2 : idx;
  const a = keys[segIdx];
  const b = keys[segIdx + 1];
  const span = b.t - a.t;
  if (span <= 0) return 0;
  const h = Math.min(1e-4, span * 0.01);
  const t0 = Math.max(a.t, localProgramSec - h);
  const t1 = Math.min(b.t, localProgramSec + h);
  if (t1 <= t0) return 0;
  return (sourceTimeAt(clip, t1) - sourceTimeAt(clip, t0)) / (t1 - t0);
}

/**
 * Generates a C1-smooth bullet-time freeze curve: linear approach, eased deceleration
 * into a flat source-time plateau, eased acceleration out, and linear continuation.
 */
export function makeBulletTimeFreeze({
  atSec,
  freezeSec,
  rampSec = 0.5,
  sourceAtFreeze = null,
  sourceStart = null,
  speed = 1,
  duration,
} = {}) {
  if (typeof atSec !== 'number' || !Number.isFinite(atSec) || atSec < 0) {
    throw new Error(`atSec must be a finite number >= 0, got ${JSON.stringify(atSec)}`);
  }
  if (typeof freezeSec !== 'number' || !Number.isFinite(freezeSec) || freezeSec <= 0) {
    throw new Error(`freezeSec must be a finite number > 0, got ${JSON.stringify(freezeSec)}`);
  }
  if (typeof rampSec !== 'number' || !Number.isFinite(rampSec) || rampSec < 0) {
    throw new Error(`rampSec must be a finite number >= 0, got ${JSON.stringify(rampSec)}`);
  }
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
    throw new Error(`speed must be a finite number > 0, got ${JSON.stringify(speed)}`);
  }
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < atSec + freezeSec) {
    throw new Error(`duration must be finite and >= atSec + freezeSec (${atSec + freezeSec}), got ${JSON.stringify(duration)}`);
  }
  if (sourceAtFreeze !== null && (typeof sourceAtFreeze !== 'number' || !Number.isFinite(sourceAtFreeze) || sourceAtFreeze < 0)) {
    throw new Error(`sourceAtFreeze must be finite >= 0 when provided, got ${JSON.stringify(sourceAtFreeze)}`);
  }
  if (sourceStart !== null && (typeof sourceStart !== 'number' || !Number.isFinite(sourceStart) || sourceStart < 0)) {
    throw new Error(`sourceStart must be finite >= 0 when provided, got ${JSON.stringify(sourceStart)}`);
  }

  const freezeStart = atSec;
  const freezeEnd = atSec + freezeSec;
  const rampInStart = Math.max(0, freezeStart - rampSec);
  const rampInLen = freezeStart - rampInStart;
  const rampOutEnd = Math.min(duration, freezeEnd + rampSec);
  const rampOutLen = rampOutEnd - freezeEnd;

  let s0;
  let sRampIn;
  let sFreeze;
  if (sourceAtFreeze !== null) {
    sFreeze = sourceAtFreeze;
    sRampIn = Math.max(0, sFreeze - rampInLen * speed * 0.5);
    s0 = sourceStart !== null ? sourceStart : Math.max(0, sRampIn - rampInStart * speed);
  } else {
    s0 = sourceStart ?? 0;
    sRampIn = s0 + rampInStart * speed;
    sFreeze = sRampIn + rampInLen * speed * 0.5;
  }

  const sRampOut = sFreeze + rampOutLen * speed * 0.5;
  const tailLen = duration - rampOutEnd;
  const sEnd = sRampOut + tailLen * speed;

  const keys = [];
  if (rampInStart > 0) {
    keys.push({
      t: 0,
      sourceSec: s0,
      easeOut: copyHandle(EASE_OUT_LINEAR),
      easeIn: copyHandle(EASE_IN_LINEAR),
    });
  }
  if (rampInLen > 0) {
    keys.push({
      t: rampInStart,
      sourceSec: rampInStart > 0 ? sRampIn : s0,
      easeOut: copyHandle(RAMP_TO_HOLD_OUT),
      easeIn: copyHandle(EASE_IN_LINEAR),
    });
  }
  keys.push({
    t: freezeStart,
    sourceSec: sFreeze,
    easeOut: copyHandle(EASE_OUT_LINEAR),
    easeIn: copyHandle(rampInLen > 0 ? RAMP_TO_HOLD_IN : EASE_IN_LINEAR),
  });
  keys.push({
    t: freezeEnd,
    sourceSec: sFreeze,
    easeOut: copyHandle(rampOutLen > 0 ? HOLD_TO_RAMP_OUT : EASE_OUT_LINEAR),
    easeIn: copyHandle(EASE_IN_LINEAR),
  });
  if (rampOutLen > 0) {
    keys.push({
      t: rampOutEnd,
      sourceSec: sRampOut,
      easeOut: copyHandle(EASE_OUT_LINEAR),
      easeIn: copyHandle(HOLD_TO_RAMP_IN),
    });
  }
  if (tailLen > 0) {
    keys.push({
      t: duration,
      sourceSec: sEnd,
      easeOut: copyHandle(EASE_OUT_LINEAR),
      easeIn: copyHandle(EASE_IN_LINEAR),
    });
  }

  return validateTimeRemap(keys);
}

/**
 * Generates a reverse-playback ramp from `sourceStart` down to `sourceEnd`
 * over `[startSec, startSec + duration]`.
 */
export function makeReverseRamp({
  startSec = 0,
  duration,
  sourceStart,
  sourceEnd = 0,
  rampSec = 0.4,
} = {}) {
  if (typeof startSec !== 'number' || !Number.isFinite(startSec) || startSec < 0) {
    throw new Error(`startSec must be finite >= 0, got ${JSON.stringify(startSec)}`);
  }
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new Error(`duration must be finite > 0, got ${JSON.stringify(duration)}`);
  }
  if (typeof sourceStart !== 'number' || !Number.isFinite(sourceStart) || sourceStart < 0) {
    throw new Error(`sourceStart must be finite >= 0, got ${JSON.stringify(sourceStart)}`);
  }
  if (typeof sourceEnd !== 'number' || !Number.isFinite(sourceEnd) || sourceEnd < 0) {
    throw new Error(`sourceEnd must be finite >= 0, got ${JSON.stringify(sourceEnd)}`);
  }
  if (sourceStart <= sourceEnd) {
    throw new Error(`reverse ramp requires sourceStart (${sourceStart}) > sourceEnd (${sourceEnd})`);
  }
  if (typeof rampSec !== 'number' || !Number.isFinite(rampSec) || rampSec < 0) {
    throw new Error(`rampSec must be finite >= 0, got ${JSON.stringify(rampSec)}`);
  }

  const endSec = startSec + duration;
  if (rampSec === 0) {
    return validateTimeRemap([
      { t: startSec, sourceSec: sourceStart, easeOut: copyHandle(EASE_OUT_LINEAR), easeIn: copyHandle(EASE_IN_LINEAR) },
      { t: endSec, sourceSec: sourceEnd, easeOut: copyHandle(EASE_OUT_LINEAR), easeIn: copyHandle(EASE_IN_LINEAR) },
    ]);
  }

  if (rampSec * 2 >= duration) {
    return validateTimeRemap([
      { t: startSec, sourceSec: sourceStart, easeOut: copyHandle(HOLD_TO_RAMP_OUT), easeIn: copyHandle(EASE_IN_LINEAR) },
      { t: endSec, sourceSec: sourceEnd, easeOut: copyHandle(EASE_OUT_LINEAR), easeIn: copyHandle(RAMP_TO_HOLD_IN) },
    ]);
  }

  // Total source span covered by C1 ramp-in + linear cruise + C1 ramp-out is (duration - rampSec) * v.
  const cruiseSpeed = (sourceStart - sourceEnd) / (duration - rampSec);
  const rampDelta = 0.5 * rampSec * cruiseSpeed;

  return validateTimeRemap([
    {
      t: startSec,
      sourceSec: sourceStart,
      easeOut: copyHandle(HOLD_TO_RAMP_OUT),
      easeIn: copyHandle(EASE_IN_LINEAR),
    },
    {
      t: startSec + rampSec,
      sourceSec: sourceStart - rampDelta,
      easeOut: copyHandle(EASE_OUT_LINEAR),
      easeIn: copyHandle(HOLD_TO_RAMP_IN),
    },
    {
      t: endSec - rampSec,
      sourceSec: sourceEnd + rampDelta,
      easeOut: copyHandle(RAMP_TO_HOLD_OUT),
      easeIn: copyHandle(EASE_IN_LINEAR),
    },
    {
      t: endSec,
      sourceSec: sourceEnd,
      easeOut: copyHandle(EASE_OUT_LINEAR),
      easeIn: copyHandle(RAMP_TO_HOLD_IN),
    },
  ]);
}
