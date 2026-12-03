// 2D Look Morph Pad (XY bilinear blender) and Synplant-style deterministic Look Breeder.

import { presetCarriesLookName, snapScalar } from './format.js';

export const DEFAULT_MORPH_CORNERS = Object.freeze(['blackwall', 'cascade', 'ember', 'ghost']);

const CLAMP01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Whether a registry spec is an editable look parameter that morphing and breeding may touch. */
function isMorphableParam(name, spec) {
  if (!spec || typeof spec !== 'object') return false;
  if (spec.tag === 'composition' || spec.tag === 'view') return false;
  if (spec.kind === 'pose' || spec.kind === 'placement') return false;
  return presetCarriesLookName(name, spec.group);
}

/** Deterministic 32-bit PRNG (Mulberry32) yielding uniform floats in [0, 1). */
function mulberry32(seed) {
  let state = (Number(seed) | 0) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normalise reading weights so the cloud stays visible and never exceeds unit total weight. */
function balanceReadings(values, paramSpecs, readingNames) {
  if (readingNames.length === 0) return;
  let total = 0;
  for (const name of readingNames) {
    const v = values[name];
    if (Number.isFinite(v) && v > 0) total += v;
  }
  if (total <= 1e-6) {
    const primary = readingNames.includes('readRgb') ? 'readRgb' : readingNames[0];
    for (const name of readingNames) {
      values[name] = snapScalar(paramSpecs[name], name === primary ? 1 : 0);
    }
    return;
  }
  if (total > 1 + 1e-6) {
    const scale = 1 / total;
    for (const name of readingNames) {
      values[name] = snapScalar(paramSpecs[name], (values[name] ?? 0) * scale);
    }
    let after = 0;
    let largest = readingNames[0];
    for (const name of readingNames) {
      after += values[name];
      if (values[name] > values[largest]) largest = name;
    }
    if (after <= 1e-6) {
      values[largest] = snapScalar(paramSpecs[largest], 1);
    }
  }
}

/**
 * Bilinearly interpolates four corner look maps (`tl`, `tr`, `bl`, `br`) at `(x, y)` in `[0, 1]`.
 *
 * Skips framing, view, and composition parameters, snaps every scalar onto its step grid via
 * `snapScalar`, and keeps reading weights coherent so the cloud never vanishes or washes out.
 */
export function blendLooks(corners, x, y, paramSpecs) {
  const u = CLAMP01(x);
  const v = CLAMP01(y);
  const wTL = (1 - u) * (1 - v);
  const wTR = u * (1 - v);
  const wBL = (1 - u) * v;
  const wBR = u * v;

  const tl = corners?.tl ?? {};
  const tr = corners?.tr ?? {};
  const bl = corners?.bl ?? {};
  const br = corners?.br ?? {};

  const out = {};
  const readingNames = [];
  const rawReadings = {};

  for (const [name, spec] of Object.entries(paramSpecs ?? {})) {
    if (!isMorphableParam(name, spec)) continue;
    if (spec.kind === 'step' || typeof spec.def === 'boolean') {
      const bTL = typeof tl[name] === 'boolean' ? tl[name] : Boolean(spec.def);
      const bTR = typeof tr[name] === 'boolean' ? tr[name] : Boolean(spec.def);
      const bBL = typeof bl[name] === 'boolean' ? bl[name] : Boolean(spec.def);
      const bBR = typeof br[name] === 'boolean' ? br[name] : Boolean(spec.def);
      const score = (bTL ? wTL : 0) + (bTR ? wTR : 0) + (bBL ? wBL : 0) + (bBR ? wBR : 0);
      out[name] = score >= 0.5;
      continue;
    }
    const vTL = Number.isFinite(tl[name]) ? tl[name] : spec.def;
    const vTR = Number.isFinite(tr[name]) ? tr[name] : spec.def;
    const vBL = Number.isFinite(bl[name]) ? bl[name] : spec.def;
    const vBR = Number.isFinite(br[name]) ? br[name] : spec.def;
    const blended = wTL * vTL + wTR * vTR + wBL * vBL + wBR * vBR;
    if (spec.reading === true) {
      readingNames.push(name);
      rawReadings[name] = blended;
    }
    out[name] = snapScalar(spec, blended);
  }

  if (readingNames.length > 0) {
    let rawSum = 0;
    for (const name of readingNames) rawSum += Math.max(0, rawReadings[name]);
    if (rawSum > 1 + 1e-6) {
      const scale = 1 / rawSum;
      for (const name of readingNames) {
        out[name] = snapScalar(paramSpecs[name], Math.max(0, rawReadings[name]) * scale);
      }
    } else if (rawSum <= 1e-6) {
      balanceReadings(out, paramSpecs, readingNames);
    }
  }

  return out;
}

/** Archetype families for Synplant-style diverse yet coherent look breeding. */
const BREED_ARCHETYPES = [
  'chromatic',
  'reading',
  'matrix',
  'signal',
  'analog',
  'temporal',
];

/**
 * Generates `count` deterministic, aesthetically coherent look variations around `baseValues`.
 *
 * Zero chaos returns exact sanitized copies of `baseValues`. Every scalar is strictly clamped and
 * snapped through `snapScalar`, framing/composition parameters are excluded, and reading weights
 * remain coherent.
 */
export function mutateLook(baseValues, paramSpecs, { chaos = 0.5, seed = 1, count = 6 } = {}) {
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 6));
  if (n === 0) return [];

  const c = CLAMP01(chaos);
  const specs = paramSpecs ?? {};
  const eligible = [];
  const readingNames = [];
  const cleanBase = {};

  for (const [name, spec] of Object.entries(specs)) {
    if (!isMorphableParam(name, spec)) continue;
    eligible.push([name, spec]);
    if (spec.reading === true) readingNames.push(name);
    if (spec.kind === 'step' || typeof spec.def === 'boolean') {
      cleanBase[name] = typeof baseValues?.[name] === 'boolean' ? baseValues[name] : Boolean(spec.def);
    } else {
      const raw = Number.isFinite(baseValues?.[name]) ? baseValues[name] : spec.def;
      cleanBase[name] = snapScalar(spec, raw);
    }
  }

  if (c === 0) {
    return Array.from({ length: n }, () => ({ ...cleanBase }));
  }

  const rng = mulberry32(seed);
  const signed = () => rng() * 2 - 1;
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const offset = Math.floor(rng() * BREED_ARCHETYPES.length);

  const nudge = (out, name, fraction, { floor = null, ceiling = null } = {}) => {
    const spec = specs[name];
    if (!spec || !Object.hasOwn(out, name) || typeof out[name] === 'boolean') return;
    const span = spec.max - spec.min;
    const lo = floor === null ? spec.min : Math.max(spec.min, floor);
    const hi = ceiling === null ? spec.max : Math.min(spec.max, ceiling);
    const next = out[name] + signed() * span * fraction;
    out[name] = snapScalar(spec, Math.min(hi, Math.max(lo, next)));
  };

  const lift = (out, name, loFrac, hiFrac) => {
    const spec = specs[name];
    if (!spec || !Object.hasOwn(out, name) || typeof out[name] === 'boolean') return;
    const span = spec.max - spec.min;
    const target = spec.min + span * (loFrac + rng() * (hiFrac - loFrac));
    const mix = 0.35 + 0.65 * c;
    out[name] = snapScalar(spec, out[name] * (1 - mix) + target * mix);
  };

  const results = [];
  for (let i = 0; i < n; i++) {
    const out = { ...cleanBase };
    const archetype = BREED_ARCHETYPES[(offset + i) % BREED_ARCHETYPES.length];

    // Subtle global exposure / tone breathing across every branch.
    nudge(out, 'exposure', 0.14 * c, { floor: 0.35, ceiling: 2.6 });
    nudge(out, 'bloom', 0.32 * c);
    nudge(out, 'rim', 0.25 * c);

    if (archetype === 'chromatic') {
      lift(out, 'duotone.amount', 0.35, 0.98);
      nudge(out, 'duotone.hue', 0.45 * c + 0.12);
      nudge(out, 'duotone.split', 0.35 * c);
      nudge(out, 'duotone.span', 0.3 * c);
      nudge(out, 'rgbSaturation', 0.3 * c);
      nudge(out, 'halation.amount', 0.4 * c);
      nudge(out, 'halation.tint', 0.4 * c);
      nudge(out, 'thermal.amount', 0.25 * c);
    } else if (archetype === 'reading') {
      if (readingNames.length > 0) {
        const chosen = pick(readingNames);
        const secondary = pick(readingNames);
        const raw = {};
        let sum = 0;
        for (const rName of readingNames) {
          let w = out[rName] * (1 - 0.85 * c);
          if (rName === chosen) w += (0.55 + 0.45 * rng()) * c;
          if (rName === secondary && secondary !== chosen) w += 0.35 * rng() * c;
          raw[rName] = Math.max(0, w);
          sum += raw[rName];
        }
        const scale = sum > 1e-6 ? 1 / sum : 1;
        for (const rName of readingNames) {
          out[rName] = snapScalar(specs[rName], raw[rName] * scale);
        }
      }
      nudge(out, 'ghost.rim', 0.3 * c);
      nudge(out, 'ghost.fill', 0.3 * c);
      nudge(out, 'contour.bands', 0.35 * c);
      nudge(out, 'contour.width', 0.3 * c);
      nudge(out, 'blackwall.sweep', 0.35 * c);
      nudge(out, 'blackwall.scan', 0.4 * c);
      nudge(out, 'depthGamma', 0.25 * c);
    } else if (archetype === 'matrix') {
      lift(out, 'lattice.amount', 0.3, 1.0);
      nudge(out, 'cell', 0.22 * c, { floor: 0.015, ceiling: 0.18 });
      lift(out, 'glyph.amount', 0.25, 1.0);
      nudge(out, 'glyph.tone', 0.4 * c);
      nudge(out, 'glyph.rain', 0.45 * c);
      nudge(out, 'rain.amount', 0.45 * c);
      nudge(out, 'pointSize', 0.12 * c, { floor: 2.5, ceiling: 20 });
      nudge(out, 'raster.amount', 0.35 * c);
    } else if (archetype === 'signal') {
      lift(out, 'glitch.amount', 0.12, 0.72);
      nudge(out, 'glitch.density', 0.4 * c);
      nudge(out, 'glitch.shove', 0.4 * c);
      nudge(out, 'glitch.tint', 0.4 * c);
      nudge(out, 'glitch.bands', 0.4 * c);
      nudge(out, 'rgbsplit.amount', 0.45 * c);
      nudge(out, 'grain.amount', 0.4 * c);
      nudge(out, 'crush', 0.35 * c);
      nudge(out, 'raster.amount', 0.3 * c);
    } else if (archetype === 'analog') {
      lift(out, 'halation.amount', 0.25, 0.9);
      nudge(out, 'halation.radius', 0.4 * c);
      nudge(out, 'halation.threshold', 0.35 * c);
      nudge(out, 'halation.tint', 0.4 * c);
      lift(out, 'bloom', 0.2, 0.85);
      nudge(out, 'trails', 0.45 * c);
      nudge(out, 'vignette.amount', 0.35 * c);
      nudge(out, 'streak.amount', 0.4 * c);
      nudge(out, 'grain.amount', 0.3 * c);
      if (Object.hasOwn(out, 'additive') && rng() < 0.45 * c) {
        out.additive = !out.additive;
      }
    } else if (archetype === 'temporal') {
      lift(out, 'datamosh.amount', 0.2, 0.85);
      nudge(out, 'datamosh.reach', 0.4 * c);
      nudge(out, 'datamosh.decay', 0.25 * c);
      nudge(out, 'datamosh.splay', 0.4 * c);
      nudge(out, 'trails', 0.45 * c);
      nudge(out, 'wake', 0.35 * c);
      nudge(out, 'fade', 0.25 * c);
      nudge(out, 'noise.amount', 0.3 * c);
      nudge(out, 'ripple.amount', 0.3 * c);
    }

    // Secondary cross-pollination scales in at higher chaos for richer surprises.
    if (c > 0.35) {
      const secondary = 0.22 * (c - 0.35);
      nudge(out, 'duotone.hue', secondary);
      nudge(out, 'glitch.amount', secondary);
      nudge(out, 'halation.amount', secondary);
      nudge(out, 'datamosh.amount', secondary);
      nudge(out, 'rgbsplit.amount', secondary);
      nudge(out, 'pointSize', secondary * 0.4, { floor: 2.5, ceiling: 24 });
    }

    // Final guarantee: coherent reading weights and every scalar snapped to bounds/step grid.
    balanceReadings(out, specs, readingNames);
    for (const [name, spec] of eligible) {
      if (spec.kind === 'step' || typeof spec.def === 'boolean') {
        out[name] = Boolean(out[name]);
      } else {
        out[name] = snapScalar(spec, out[name]);
      }
    }
    results.push(out);
  }

  return results;
}

/** Converts HSL (degrees 0..360, sat 0..100, light 0..100) to CSS hsl() string. */
function hsl(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  return `hsl(${Math.round(hue)} ${Math.round(s)}% ${Math.round(l)}%)`;
}

/**
 * Derives a 3-stop visual palette swatch and up to 3 concise plain-language trait tags for a look.
 * When `baseValues` is provided, tags prioritise traits that moved significantly from the base.
 */
export function describeLookTraits(values, baseValues = null) {
  const v = values ?? {};
  const duotoneAmt = v['duotone.amount'] ?? 0;
  const duotoneHue = v['duotone.hue'] ?? 0;
  const duotoneSplit = v['duotone.split'] ?? 0.5;
  const blackwall = v['blackwall.amount'] ?? 0;
  const ghost = v['ghost.amount'] ?? 0;
  const contour = v['contour.amount'] ?? 0;
  const depth = v.readDepth ?? 0;
  const thermal = v['thermal.amount'] ?? 0;
  const halation = v['halation.amount'] ?? 0;
  const halationTint = v['halation.tint'] ?? 0.35;
  const exposure = v.exposure ?? 1.15;
  const bloom = v.bloom ?? 0;

  let baseHue = 175;
  let accentHue = 195;
  let sat = 52;
  if (duotoneAmt > 0.15) {
    baseHue = duotoneHue;
    accentHue = duotoneHue + 90 + duotoneSplit * 150;
    sat = 45 + duotoneAmt * 42;
  } else if (thermal > 0.2) {
    baseHue = 18;
    accentHue = 280;
    sat = 82;
  } else if (blackwall > 0.35) {
    baseHue = 352;
    accentHue = 18;
    sat = 74;
  } else if (ghost > 0.35) {
    baseHue = 194;
    accentHue = 215;
    sat = 44;
  } else if (contour > 0.35) {
    baseHue = 165;
    accentHue = 135;
    sat = 64;
  } else if (depth > 0.35) {
    baseHue = 205;
    accentHue = 172;
    sat = 38;
  }

  const lightBoost = Math.min(18, Math.max(-12, (exposure - 1) * 10 + bloom * 14));
  const c1 = hsl(baseHue, sat, Math.max(12, Math.min(54, 20 + lightBoost * 0.4)));
  const c2 = hsl(
    halation > 0.2 ? 12 + halationTint * 28 : (baseHue + accentHue) * 0.5,
    Math.min(92, sat + 12),
    Math.max(26, Math.min(72, 46 + lightBoost * 0.7)),
  );
  const c3 = hsl(accentHue, Math.min(95, sat + 16), Math.max(36, Math.min(84, 62 + lightBoost)));

  const candidates = [
    ['duotone', v['duotone.amount'] ?? 0, baseValues?.['duotone.amount'] ?? 0, 0.15],
    ['glitch', v['glitch.amount'] ?? 0, baseValues?.['glitch.amount'] ?? 0, 0.08],
    ['glyph', v['glyph.amount'] ?? 0, baseValues?.['glyph.amount'] ?? 0, 0.15],
    ['lattice', v['lattice.amount'] ?? 0, baseValues?.['lattice.amount'] ?? 0, 0.15],
    ['halation', v['halation.amount'] ?? 0, baseValues?.['halation.amount'] ?? 0, 0.12],
    ['datamosh', v['datamosh.amount'] ?? 0, baseValues?.['datamosh.amount'] ?? 0, 0.12],
    ['bloom', v.bloom ?? 0, baseValues?.bloom ?? 0, 0.18],
    ['trails', v.trails ?? 0, baseValues?.trails ?? 0, 0.15],
    ['blackwall', blackwall, baseValues?.['blackwall.amount'] ?? 0, 0.25],
    ['ghost', ghost, baseValues?.['ghost.amount'] ?? 0, 0.25],
    ['contour', contour, baseValues?.['contour.amount'] ?? 0, 0.25],
    ['depth', depth, baseValues?.readDepth ?? 0, 0.25],
    ['rgbsplit', (v['rgbsplit.amount'] ?? 0) / 3, (baseValues?.['rgbsplit.amount'] ?? 0) / 3, 0.12],
    ['raster', v['raster.amount'] ?? 0, baseValues?.['raster.amount'] ?? 0, 0.15],
  ];

  const scored = candidates
    .map(([label, val, baseVal, floor]) => {
      const delta = baseValues ? Math.abs(val - baseVal) : val;
      const active = val >= floor;
      return { label, score: active ? delta + val * 0.25 : 0 };
    })
    .filter((item) => item.score > 0.04)
    .sort((a, b) => b.score - a.score);

  const tags = scored.slice(0, 3).map((item) => item.label);
  if (tags.length === 0) tags.push('clean');
  return { swatch: [c1, c2, c3], tags };
}

/** Injects darkroom widget styles once when running inside a browser document. */
function ensureMorphStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('look-morph-styles')) return;
  const style = document.createElement('style');
  style.id = 'look-morph-styles';
  style.textContent = `
    .morph-widget, .breeder-widget { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
    .morph-corner-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .morph-corner-row select {
      width: 100%; min-width: 0; height: 24px; padding: 0 5px;
      border: 1px solid var(--line, rgba(255,255,255,0.1)); border-radius: 0;
      background: var(--paper-1, #0d1014); color: var(--ink, #e8ecf1);
      font: inherit; font-size: 11px; color-scheme: dark;
    }
    .morph-canvas {
      width: 100%; height: 124px; display: block; cursor: crosshair; touch-action: none;
      border: 1px solid var(--line-2, rgba(255,255,255,0.2));
      background: var(--paper-1, #0d1014);
    }
    .morph-canvas:focus-visible { outline: 1px solid var(--accent, #5ad1c4); outline-offset: -1px; }
    .morph-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .morph-coords { color: var(--dim, #7d8794); font-variant-numeric: tabular-nums; font-size: 11px; }
    .morph-btn, .breeder-btn {
      height: 24px; padding: 0 8px; border: 1px solid var(--line-2, rgba(255,255,255,0.2));
      border-radius: 0; background: var(--paper-2, #151920); color: var(--ink, #e8ecf1);
      font: inherit; font-size: 11px; cursor: pointer;
    }
    .morph-btn:hover, .breeder-btn:hover { border-color: var(--accent, #5ad1c4); color: var(--accent, #5ad1c4); }
    .breeder-bar { display: flex; align-items: center; gap: 6px; }
    .breeder-bar span { color: var(--dim, #7d8794); font-size: 11px; }
    .breeder-bar input[type=range] { flex: 1; min-width: 0; }
    .breeder-bar output { width: 30px; text-align: right; font-variant-numeric: tabular-nums; font-size: 11px; }
    .breeder-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
    .breeder-card {
      display: flex; flex-direction: column; gap: 4px; padding: 5px; text-align: left;
      border: 1px solid var(--line, rgba(255,255,255,0.1)); border-radius: 0;
      background: var(--paper-1, #0d1014); color: var(--ink, #e8ecf1);
      font: inherit; font-size: 10px; cursor: pointer;
    }
    .breeder-card:hover, .breeder-card:focus-visible { border-color: var(--accent, #5ad1c4); outline: none; }
    .breeder-card[aria-pressed="true"] { border-color: var(--accent, #5ad1c4); background: var(--paper-2, #151920); }
    .breeder-swatch { display: grid; grid-template-columns: 1fr 1fr 1fr; height: 14px; width: 100%; }
    .breeder-tags { display: flex; flex-wrap: wrap; gap: 3px; }
    .breeder-tag {
      padding: 1px 4px; background: var(--paper-2, #151920);
      color: var(--dim, #7d8794); font-size: 10px; line-height: 1.2;
    }
  `;
  document.head.appendChild(style);
}

/**
 * Interactive 2D Look Morph Pad widget (`createMorphPad(ctx)`).
 *
 * `ctx`: `{ container?, getPresets, getParamSpecs, preview, commit, keyMorph? }`.
 */
export function createMorphPad(ctx = {}) {
  ensureMorphStyles();

  const root = document.createElement('div');
  root.className = 'morph-widget';

  const topRow = document.createElement('div');
  topRow.className = 'morph-corner-row';
  const bottomRow = document.createElement('div');
  bottomRow.className = 'morph-corner-row';

  const selects = {
    tl: document.createElement('select'),
    tr: document.createElement('select'),
    bl: document.createElement('select'),
    br: document.createElement('select'),
  };
  selects.tl.setAttribute('aria-label', 'Top left preset');
  selects.tr.setAttribute('aria-label', 'Top right preset');
  selects.bl.setAttribute('aria-label', 'Bottom left preset');
  selects.br.setAttribute('aria-label', 'Bottom right preset');
  topRow.append(selects.tl, selects.tr);
  bottomRow.append(selects.bl, selects.br);

  const canvas = document.createElement('canvas');
  canvas.className = 'morph-canvas';
  canvas.width = 272;
  canvas.height = 168;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'slider');
  canvas.setAttribute('aria-label', 'Look morph pad');

  const foot = document.createElement('div');
  foot.className = 'morph-foot';
  const coords = document.createElement('span');
  coords.className = 'morph-coords';
  const keyBtn = document.createElement('button');
  keyBtn.type = 'button';
  keyBtn.className = 'morph-btn';
  keyBtn.textContent = 'Key morph';
  foot.append(coords, keyBtn);

  root.append(topRow, canvas, bottomRow, foot);
  if (ctx.container) ctx.container.appendChild(root);

  let posX = 0.5;
  let posY = 0.5;
  let dragging = false;
  let presetMap = new Map();
  const cornerKeys = { tl: DEFAULT_MORPH_CORNERS[0], tr: DEFAULT_MORPH_CORNERS[1], bl: DEFAULT_MORPH_CORNERS[2], br: DEFAULT_MORPH_CORNERS[3] };

  const loadPresets = () => {
    const raw = typeof ctx.getPresets === 'function' ? ctx.getPresets() : [];
    const list = Array.isArray(raw) ? raw : Object.entries(raw ?? {}).map(([name, values]) => ({ name, values }));
    presetMap = new Map(list.map((p) => [p.name, p.values ?? p]));
    const names = [...presetMap.keys()];
    const slots = ['tl', 'tr', 'bl', 'br'];
    slots.forEach((slot, idx) => {
      const sel = selects[slot];
      sel.replaceChildren(...names.map((name) => new Option(name, name)));
      if (!presetMap.has(cornerKeys[slot])) {
        const defName = DEFAULT_MORPH_CORNERS[idx];
        cornerKeys[slot] = presetMap.has(defName) ? defName : (names[idx % Math.max(1, names.length)] ?? '');
      }
      sel.value = cornerKeys[slot];
    });
  };

  const currentCorners = () => ({
    tl: presetMap.get(cornerKeys.tl) ?? {},
    tr: presetMap.get(cornerKeys.tr) ?? {},
    bl: presetMap.get(cornerKeys.bl) ?? {},
    br: presetMap.get(cornerKeys.br) ?? {},
  });

  const computeValues = () => {
    const specs = typeof ctx.getParamSpecs === 'function' ? ctx.getParamSpecs() : {};
    return blendLooks(currentCorners(), posX, posY, specs);
  };

  const draw = () => {
    coords.textContent = `${posX.toFixed(2)} · ${posY.toFixed(2)}`;
    canvas.setAttribute('aria-valuetext', `${posX.toFixed(2)}, ${posY.toFixed(2)}`);
    const g = canvas.getContext?.('2d');
    if (!g) return;

    const w = canvas.width;
    const h = canvas.height;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#090c10';
    g.fillRect(0, 0, w, h);

    const corners = currentCorners();
    const cornerSpots = [
      [0, 0, describeLookTraits(corners.tl).swatch[1]],
      [w, 0, describeLookTraits(corners.tr).swatch[1]],
      [0, h, describeLookTraits(corners.bl).swatch[1]],
      [w, h, describeLookTraits(corners.br).swatch[1]],
    ];
    for (const [cx, cy, color] of cornerSpots) {
      const grad = g.createRadialGradient(cx, cy, 4, cx, cy, Math.hypot(w, h) * 0.72);
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'rgba(9, 12, 16, 0)');
      g.globalAlpha = 0.28;
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    }
    g.globalAlpha = 1;

    // Darkroom 4x4 grid.
    g.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = Math.round((w * i) / 4) + 0.5;
      const gy = Math.round((h * i) / 4) + 0.5;
      g.beginPath();
      g.moveTo(gx, 0); g.lineTo(gx, h);
      g.moveTo(0, gy); g.lineTo(w, gy);
      g.stroke();
    }

    // Corner preset labels.
    g.fillStyle = 'rgba(232, 236, 241, 0.58)';
    g.font = '10px "JetBrains Mono", ui-monospace, monospace';
    g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText(cornerKeys.tl || '', 6, 5);
    g.textAlign = 'right';
    g.fillText(cornerKeys.tr || '', w - 6, 5);
    g.textAlign = 'left'; g.textBaseline = 'bottom';
    g.fillText(cornerKeys.bl || '', 6, h - 5);
    g.textAlign = 'right';
    g.fillText(cornerKeys.br || '', w - 6, h - 5);

    // Crosshair and luminous puck.
    const px = posX * w;
    const py = posY * h;
    g.strokeStyle = 'rgba(90, 209, 196, 0.45)';
    g.beginPath();
    g.moveTo(px, 0); g.lineTo(px, h);
    g.moveTo(0, py); g.lineTo(w, py);
    g.stroke();

    const glow = g.createRadialGradient(px, py, 1, px, py, 16);
    glow.addColorStop(0, 'rgba(90, 209, 196, 0.75)');
    glow.addColorStop(1, 'rgba(90, 209, 196, 0)');
    g.fillStyle = glow;
    g.beginPath();
    g.arc(px, py, 16, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = '#5ad1c4';
    g.beginPath();
    g.arc(px, py, 4, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#05070a';
    g.lineWidth = 1.5;
    g.stroke();
  };

  const updateFromEvent = (e) => {
    const rect = canvas.getBoundingClientRect();
    const rw = rect.width || canvas.width;
    const rh = rect.height || canvas.height;
    posX = CLAMP01((e.clientX - rect.left) / rw);
    posY = CLAMP01((e.clientY - rect.top) / rh);
    draw();
  };

  const onPointerDown = (e) => {
    dragging = true;
    canvas.setPointerCapture?.(e.pointerId);
    updateFromEvent(e);
    ctx.preview?.(computeValues());
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    updateFromEvent(e);
    ctx.preview?.(computeValues());
  };

  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture?.(e.pointerId);
    updateFromEvent(e);
    ctx.commit?.(computeValues());
  };

  const onKeyDown = (e) => {
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === 'ArrowLeft') posX = CLAMP01(posX - step);
    else if (e.key === 'ArrowRight') posX = CLAMP01(posX + step);
    else if (e.key === 'ArrowUp') posY = CLAMP01(posY - step);
    else if (e.key === 'ArrowDown') posY = CLAMP01(posY + step);
    else return;
    e.preventDefault();
    draw();
    ctx.commit?.(computeValues());
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('keydown', onKeyDown);

  for (const slot of ['tl', 'tr', 'bl', 'br']) {
    selects[slot].addEventListener('change', () => {
      cornerKeys[slot] = selects[slot].value;
      draw();
      ctx.commit?.(computeValues());
    });
  }

  keyBtn.addEventListener('click', () => {
    ctx.keyMorph?.(computeValues());
  });

  loadPresets();
  draw();

  return {
    element: root,
    setCorners(next) {
      for (const slot of ['tl', 'tr', 'bl', 'br']) {
        if (next?.[slot] && presetMap.has(next[slot])) {
          cornerKeys[slot] = next[slot];
          selects[slot].value = next[slot];
        }
      }
      draw();
    },
    setPosition(x, y, { commit = false } = {}) {
      posX = CLAMP01(x);
      posY = CLAMP01(y);
      draw();
      const values = computeValues();
      if (commit) ctx.commit?.(values);
      return values;
    },
    getValues: computeValues,
    refresh() {
      loadPresets();
      draw();
    },
    destroy() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('keydown', onKeyDown);
      root.remove();
    },
  };
}

/**
 * Synplant-style Look Breeder strip (`createLookBreeder(ctx)`).
 *
 * `ctx`: `{ container?, getBaseValues, getParamSpecs, preview, adopt }`.
 */
export function createLookBreeder(ctx = {}) {
  ensureMorphStyles();

  const root = document.createElement('div');
  root.className = 'breeder-widget';

  const bar = document.createElement('div');
  bar.className = 'breeder-bar';
  const chaosLabel = document.createElement('span');
  chaosLabel.textContent = 'Chaos';
  const chaosSlider = document.createElement('input');
  chaosSlider.type = 'range';
  chaosSlider.min = '0.1';
  chaosSlider.max = '1.0';
  chaosSlider.step = '0.05';
  chaosSlider.value = '0.45';
  chaosSlider.setAttribute('aria-label', 'Mutation chaos');
  const chaosOut = document.createElement('output');
  chaosOut.value = '0.45';
  const mutateBtn = document.createElement('button');
  mutateBtn.type = 'button';
  mutateBtn.className = 'breeder-btn';
  mutateBtn.textContent = 'Mutate';
  bar.append(chaosLabel, chaosSlider, chaosOut, mutateBtn);

  const grid = document.createElement('div');
  grid.className = 'breeder-grid';

  root.append(bar, grid);
  if (ctx.container) ctx.container.appendChild(root);

  let seed = 1;
  let variants = [];
  let adoptedIndex = -1;
  let hoverRestore = null;

  const paintCards = (baseValues) => {
    grid.replaceChildren();
    variants.forEach((variant, idx) => {
      const { swatch, tags } = describeLookTraits(variant, baseValues);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'breeder-card';
      card.setAttribute('aria-pressed', String(idx === adoptedIndex));

      const swatchBar = document.createElement('span');
      swatchBar.className = 'breeder-swatch';
      for (const color of swatch) {
        const stop = document.createElement('i');
        stop.style.background = color;
        swatchBar.appendChild(stop);
      }

      const tagRow = document.createElement('span');
      tagRow.className = 'breeder-tags';
      for (const tag of tags) {
        const chip = document.createElement('span');
        chip.className = 'breeder-tag';
        chip.textContent = tag;
        tagRow.appendChild(chip);
      }

      card.addEventListener('pointerenter', () => {
        if (hoverRestore === null) {
          hoverRestore = typeof ctx.getBaseValues === 'function' ? { ...ctx.getBaseValues() } : null;
        }
        ctx.preview?.(variant);
      });
      card.addEventListener('pointerleave', () => {
        if (hoverRestore !== null) {
          const snap = hoverRestore;
          hoverRestore = null;
          ctx.preview?.(snap);
        }
      });
      card.addEventListener('click', () => {
        hoverRestore = null;
        adoptedIndex = idx;
        for (const child of grid.children) {
          child.setAttribute('aria-pressed', String(child === card));
        }
        ctx.adopt?.(variant);
      });

      card.append(swatchBar, tagRow);
      grid.appendChild(card);
    });
  };

  const mutate = (overrideSeed) => {
    const base = typeof ctx.getBaseValues === 'function' ? ctx.getBaseValues() : {};
    const specs = typeof ctx.getParamSpecs === 'function' ? ctx.getParamSpecs() : {};
    const chaos = Number(chaosSlider.value);
    const runSeed = overrideSeed !== undefined ? overrideSeed : seed++;
    adoptedIndex = -1;
    hoverRestore = null;
    variants = mutateLook(base, specs, { chaos, seed: runSeed, count: 6 });
    paintCards(base);
    return variants;
  };

  chaosSlider.addEventListener('input', () => {
    chaosOut.value = Number(chaosSlider.value).toFixed(2);
  });
  mutateBtn.addEventListener('click', () => { mutate(); });

  return {
    element: root,
    mutate,
    getVariants: () => variants.slice(),
    setChaos(v) {
      const clamped = Math.min(1, Math.max(0.1, Number(v) || 0.45));
      chaosSlider.value = clamped.toFixed(2);
      chaosOut.value = clamped.toFixed(2);
    },
    destroy() {
      root.remove();
    },
  };
}
