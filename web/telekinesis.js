// Pure-JS depth-grid foreground peak tracker ("Body Telekinesis"): finds the closest
// coherent foreground cluster inside the crop box in sensor metres and maps it onto
// regionCentre (and optional regionSoft / latticeCell).

import { FRAMING_DEFAULTS, outsideCropBox, unprojectPixel } from './crop-box.js';

export const TELEKINESIS_DEFAULTS = Object.freeze({
  stride: 2,
  binSizeMm: 20,
  clusterBandM: 0.15,
  spatialRadiusM: 0.35,
  minSamples: 8,
  minDepthMm: 200,
  maxDepthMm: 8000,
  smoothingSec: 0.08,
});

const GRID_BINS = 16;
const scratchPoint = { x: 0, y: 0, z: 0 };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function normalizeCrop(cropFaces) {
  if (!cropFaces || typeof cropFaces !== 'object') return FRAMING_DEFAULTS;
  return {
    crop: cropFaces.crop !== undefined ? Boolean(cropFaces.crop) : true,
    near: Number.isFinite(cropFaces.near) ? cropFaces.near : FRAMING_DEFAULTS.near,
    far: Number.isFinite(cropFaces.far) ? cropFaces.far : FRAMING_DEFAULTS.far,
    left: Number.isFinite(cropFaces.left) ? cropFaces.left : FRAMING_DEFAULTS.left,
    right: Number.isFinite(cropFaces.right) ? cropFaces.right : FRAMING_DEFAULTS.right,
    bottom: Number.isFinite(cropFaces.bottom) ? cropFaces.bottom : FRAMING_DEFAULTS.bottom,
    top: Number.isFinite(cropFaces.top) ? cropFaces.top : FRAMING_DEFAULTS.top,
  };
}

/**
 * Finds the closest coherent foreground cluster inside `cropFaces` in sensor metres.
 * Rejects isolated single-pixel depth spikes and spatially disjoint clusters at the same depth.
 */
export function trackDepthPeak(depthU16, width, height, intrinsics, cropFaces, options = {}) {
  const empty = { found: false, position: null, depthM: null, sampleCount: 0, spreadM: 0 };
  if (!depthU16 || typeof depthU16.length !== 'number') return empty;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return empty;
  if (depthU16.length < width * height) return empty;
  if (!intrinsics || !(intrinsics.fx > 0) || !(intrinsics.fy > 0)
    || !Number.isFinite(intrinsics.cx) || !Number.isFinite(intrinsics.cy)) {
    return empty;
  }

  const stride = Math.max(1, Math.floor(options.stride ?? TELEKINESIS_DEFAULTS.stride));
  const binSizeMm = Math.max(1, Math.floor(options.binSizeMm ?? TELEKINESIS_DEFAULTS.binSizeMm));
  const clusterBandM = Math.max(0.01, Number.isFinite(options.clusterBandM) ? options.clusterBandM : TELEKINESIS_DEFAULTS.clusterBandM);
  const spatialRadiusM = Math.max(0.02, Number.isFinite(options.spatialRadiusM) ? options.spatialRadiusM : TELEKINESIS_DEFAULTS.spatialRadiusM);
  const minSamples = Math.max(1, Math.floor(options.minSamples ?? TELEKINESIS_DEFAULTS.minSamples));
  const minDepthMm = Math.max(1, Math.floor(options.minDepthMm ?? TELEKINESIS_DEFAULTS.minDepthMm));
  const maxDepthMm = Math.max(minDepthMm + binSizeMm, Math.floor(options.maxDepthMm ?? TELEKINESIS_DEFAULTS.maxDepthMm));

  const faces = normalizeCrop(cropFaces);
  const nearMm = faces.crop ? Math.max(minDepthMm, Math.floor(faces.near * 1000)) : minDepthMm;
  const farMm = faces.crop ? Math.min(maxDepthMm, Math.ceil(faces.far * 1000)) : maxDepthMm;
  if (farMm <= nearMm) return empty;

  const numBins = Math.ceil((farMm - nearMm) / binSizeMm) + 1;
  const hist = new Uint32Array(numBins);
  let totalValid = 0;

  // Pass 1: build depth histogram of in-crop samples.
  for (let row = 0; row < height; row += stride) {
    const rowOff = row * width;
    for (let col = 0; col < width; col += stride) {
      const mm = depthU16[rowOff + col];
      if (mm < nearMm || mm > farMm) continue;
      const zMetres = mm * 0.001;
      unprojectPixel(col, row, zMetres, intrinsics, scratchPoint);
      if (outsideCropBox(faces, scratchPoint)) continue;
      const bin = Math.floor((mm - nearMm) / binSizeMm);
      if (bin >= 0 && bin < numBins) {
        hist[bin] += 1;
        totalValid += 1;
      }
    }
  }

  if (totalValid < minSamples) return empty;

  // Locate the nearest depth band with at least `minSamples` points, rejecting single-pixel spikes.
  const bandBins = Math.max(1, Math.ceil((clusterBandM * 1000) / binSizeMm));
  let windowSum = 0;
  let frontBin = -1;
  for (let b = 0; b < numBins; b++) {
    windowSum += hist[b];
    if (b >= bandBins) windowSum -= hist[b - bandBins];
    if (windowSum >= minSamples) {
      const start = Math.max(0, b - bandBins + 1);
      // Advance past any leading empty bins so the band starts on actual surface depth.
      let firstNonEmpty = start;
      while (firstNonEmpty <= b && hist[firstNonEmpty] === 0) firstNonEmpty++;
      frontBin = firstNonEmpty;
      break;
    }
  }

  if (frontBin < 0) return empty;

  const bandLoMm = nearMm + frontBin * binSizeMm;
  const bandHiMm = Math.min(farMm, bandLoMm + clusterBandM * 1000);

  // Pass 2: locate the densest coherent image-space cell in the front depth band
  // so separated objects at similar depth do not average into empty space.
  const cellCounts = new Uint32Array(GRID_BINS * GRID_BINS);
  const cellSumX = new Float64Array(GRID_BINS * GRID_BINS);
  const cellSumY = new Float64Array(GRID_BINS * GRID_BINS);
  const cellSumZ = new Float64Array(GRID_BINS * GRID_BINS);
  const bandPts = [];

  for (let row = 0; row < height; row += stride) {
    const rowOff = row * width;
    const gy = Math.min(GRID_BINS - 1, Math.floor((row * GRID_BINS) / height));
    for (let col = 0; col < width; col += stride) {
      const mm = depthU16[rowOff + col];
      if (mm < bandLoMm || mm > bandHiMm) continue;
      const zMetres = mm * 0.001;
      unprojectPixel(col, row, zMetres, intrinsics, scratchPoint);
      if (outsideCropBox(faces, scratchPoint)) continue;
      const gx = Math.min(GRID_BINS - 1, Math.floor((col * GRID_BINS) / width));
      const idx = gy * GRID_BINS + gx;
      cellCounts[idx] += 1;
      cellSumX[idx] += scratchPoint.x;
      cellSumY[idx] += scratchPoint.y;
      cellSumZ[idx] += scratchPoint.z;
      bandPts.push(scratchPoint.x, scratchPoint.y, scratchPoint.z);
    }
  }

  if (bandPts.length / 3 < minSamples) return empty;

  let bestCell = -1;
  let bestCount = 0;
  for (let i = 0; i < cellCounts.length; i++) {
    if (cellCounts[i] > bestCount) {
      bestCount = cellCounts[i];
      bestCell = i;
    }
  }
  if (bestCell < 0 || bestCount === 0) return empty;

  const seedX = cellSumX[bestCell] / bestCount;
  const seedY = cellSumY[bestCell] / bestCount;
  const seedZ = cellSumZ[bestCell] / bestCount;
  const radius2 = spatialRadiusM * spatialRadiusM;

  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let count = 0;
  for (let i = 0; i < bandPts.length; i += 3) {
    const dx = bandPts[i] - seedX;
    const dy = bandPts[i + 1] - seedY;
    const dz = bandPts[i + 2] - seedZ;
    if (dx * dx + dy * dy + dz * dz > radius2) continue;
    sumX += bandPts[i];
    sumY += bandPts[i + 1];
    sumZ += bandPts[i + 2];
    count += 1;
  }

  if (count < minSamples) return empty;

  const cx = sumX / count;
  const cy = sumY / count;
  const cz = sumZ / count;

  let sqDist = 0;
  for (let i = 0; i < bandPts.length; i += 3) {
    const dx = bandPts[i] - seedX;
    const dy = bandPts[i + 1] - seedY;
    const dz = bandPts[i + 2] - seedZ;
    if (dx * dx + dy * dy + dz * dz > radius2) continue;
    const rx = bandPts[i] - cx;
    const ry = bandPts[i + 1] - cy;
    const rz = bandPts[i + 2] - cz;
    sqDist += rx * rx + ry * ry + rz * rz;
  }
  const spreadM = Math.sqrt(sqDist / count);

  return {
    found: true,
    position: [cx, cy, cz],
    depthM: -cz,
    sampleCount: count,
    spreadM,
  };
}

/** Maps a tracked foreground peak onto Braindance region and optional lattice parameters. */
export function mapPeakToParams(peak, {
  mapSoft = false,
  mapLattice = false,
  softRange = [0.05, 0.6],
  latticeRange = [0.01, 0.25],
  depthRange = [0.4, 3.5],
} = {}) {
  if (!peak || !peak.found || !Array.isArray(peak.position)) return null;
  const regionX = clamp(peak.position[0], -3, 3);
  const regionY = clamp(peak.position[1], -3, 3);
  const regionZ = clamp(peak.position[2], -6, 0);
  const out = {
    regionX,
    regionY,
    regionZ,
    regionCentre: [regionX, regionY, regionZ],
  };

  if (mapSoft) {
    const spreadNorm = clamp((peak.spreadM ?? 0) / 0.35, 0, 1);
    const lo = clamp(softRange[0] ?? 0.05, 0.01, 1);
    const hi = clamp(softRange[1] ?? 0.6, lo, 1);
    out.regionSoft = clamp(lo + (hi - lo) * spreadNorm, 0.01, 1);
  }

  if (mapLattice) {
    const dLo = depthRange[0] ?? 0.4;
    const dHi = Math.max(dLo + 0.05, depthRange[1] ?? 3.5);
    const depthNorm = clamp(((peak.depthM ?? dLo) - dLo) / (dHi - dLo), 0, 1);
    const cLo = clamp(latticeRange[0] ?? 0.01, 0.005, 0.5);
    const cHi = clamp(latticeRange[1] ?? 0.25, cLo, 0.5);
    const cell = clamp(cLo + (cHi - cLo) * depthNorm, 0.005, 0.5);
    out.cell = cell;
    out.latticeCell = cell;
  }

  return out;
}

/**
 * Stateful depth-peak tracker with exponential smoothing and Braindance parameter mapping.
 */
export function createTelekinesisTracker(initialOptions = {}) {
  let enabled = Boolean(initialOptions.enabled);
  let opts = {
    stride: initialOptions.stride ?? TELEKINESIS_DEFAULTS.stride,
    binSizeMm: initialOptions.binSizeMm ?? TELEKINESIS_DEFAULTS.binSizeMm,
    clusterBandM: initialOptions.clusterBandM ?? TELEKINESIS_DEFAULTS.clusterBandM,
    spatialRadiusM: initialOptions.spatialRadiusM ?? TELEKINESIS_DEFAULTS.spatialRadiusM,
    minSamples: initialOptions.minSamples ?? TELEKINESIS_DEFAULTS.minSamples,
    minDepthMm: initialOptions.minDepthMm ?? TELEKINESIS_DEFAULTS.minDepthMm,
    maxDepthMm: initialOptions.maxDepthMm ?? TELEKINESIS_DEFAULTS.maxDepthMm,
    smoothingSec: initialOptions.smoothingSec ?? TELEKINESIS_DEFAULTS.smoothingSec,
    smoothingAlpha: initialOptions.smoothingAlpha ?? null,
    mapSoft: Boolean(initialOptions.mapSoft),
    mapLattice: Boolean(initialOptions.mapLattice),
  };

  let smoothPos = null;
  let smoothSpread = 0;
  let last = { found: false, position: null, depthM: null, spreadM: 0, sampleCount: 0, params: null };

  function reset() {
    smoothPos = null;
    smoothSpread = 0;
    last = { found: false, position: null, depthM: null, spreadM: 0, sampleCount: 0, params: null };
  }

  function setEnabled(on) {
    const next = Boolean(on);
    if (!next && enabled) reset();
    enabled = next;
  }

  function setOptions(patch) {
    if (!patch || typeof patch !== 'object') return;
    opts = { ...opts, ...patch };
  }

  function update(depthU16, width, height, intrinsics, cropFaces, dtSec) {
    const raw = trackDepthPeak(depthU16, width, height, intrinsics, cropFaces, opts);
    if (!raw.found) {
      last = {
        found: false,
        position: smoothPos ? [...smoothPos] : null,
        depthM: smoothPos ? -smoothPos[2] : null,
        spreadM: smoothSpread,
        sampleCount: 0,
        params: null,
      };
      return last;
    }

    let alpha;
    if (Number.isFinite(opts.smoothingAlpha)) {
      alpha = clamp(opts.smoothingAlpha, 0, 1);
    } else if (Number.isFinite(dtSec) && dtSec >= 0 && opts.smoothingSec > 0) {
      alpha = 1 - Math.exp(-Math.min(dtSec, 0.25) / opts.smoothingSec);
    } else {
      alpha = opts.smoothingSec <= 0 ? 1 : 0.25;
    }

    if (!smoothPos) {
      smoothPos = [...raw.position];
      smoothSpread = raw.spreadM;
    } else {
      smoothPos[0] += (raw.position[0] - smoothPos[0]) * alpha;
      smoothPos[1] += (raw.position[1] - smoothPos[1]) * alpha;
      smoothPos[2] += (raw.position[2] - smoothPos[2]) * alpha;
      smoothSpread += (raw.spreadM - smoothSpread) * alpha;
    }

    const smoothedPeak = {
      found: true,
      position: [...smoothPos],
      depthM: -smoothPos[2],
      sampleCount: raw.sampleCount,
      spreadM: smoothSpread,
    };

    last = {
      ...smoothedPeak,
      raw,
      params: mapPeakToParams(smoothedPeak, opts),
    };
    return last;
  }

  return {
    setEnabled,
    isEnabled: () => enabled,
    setOptions,
    getOptions: () => ({ ...opts }),
    reset,
    update,
    lastState: () => last,
  };
}
