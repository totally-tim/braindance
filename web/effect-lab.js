// In-app live GLSL Effect Lab dialog and deterministic offline Prompt-to-Effect synthesizer.

import { CORE_PANEL_GROUP_KEYS, MANIFEST_FORMAT } from './effect-manifests.js';

export const EFFECT_RECIPES = Object.freeze([
  'waxmelt',
  'solarize',
  'vortextwist',
  'pulserings',
  'hologram',
  'prismscatter',
  'kaleidoscope',
  'pixeldrift',
]);

const BUILTIN_NAMES = new Set([
  'blackwall', 'contour', 'datamosh', 'duotone', 'edges', 'ghost', 'glitch',
  'glyph', 'grain', 'halation', 'lattice', 'mask', 'noise', 'push', 'rain',
  'raster', 'rgbsplit', 'ripple', 'stock', 'streak', 'thermal', 'vignette',
]);

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function sanitizeId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/^[0-9]+/, '');
  const base = cleaned.length >= 2 ? cleaned.slice(0, 24) : 'customfx';
  return /^[a-z][a-z0-9]*$/.test(base) ? base : 'customfx';
}

function uniqueEffectId(base, existingIds = []) {
  const taken = new Set(BUILTIN_NAMES);
  for (const key of CORE_PANEL_GROUP_KEYS) taken.add(key);
  for (const id of existingIds) taken.add(String(id).toLowerCase());
  const stem = sanitizeId(base);
  if (!taken.has(stem)) return stem;
  for (let n = 2; n < 10000; n++) {
    const candidate = `${stem.slice(0, 56)}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem.slice(0, 48)}${Date.now().toString(36)}`;
}

function titleFromPrompt(promptText, fallback) {
  const words = String(promptText || '')
    .replace(/[^A-Za-z0-9\s-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  if (!words.length) return fallback;
  return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

function makeScalarParam({ def, min, max, step, label, group, on, uniform, master = false, gates = false, under = null }) {
  const spec = {
    def,
    min,
    max,
    step,
    kind: 'scalar',
    label,
    panel: { group },
    bind: { on, uniform },
  };
  if (gates) spec.bind.gates = true;
  if (master) spec.role = 'master';
  if (under) spec.under = under;
  return spec;
}

function buildWaxMelt(id, title) {
  const uAmt = `${id}Amt`;
  const uFlow = `${id}Flow`;
  const uScale = `${id}Scale`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 0.6, step: 0.01, label: 'melt m', group: id, on: 'points', uniform: uAmt, master: true }),
      flow: makeScalarParam({ def: 0.8, min: 0, max: 4, step: 0.05, label: 'flow hz', group: id, on: 'points', uniform: uFlow, under: 'amount' }),
      scale: makeScalarParam({ def: 2.5, min: 0.5, max: 8, step: 0.1, label: 'drip scale', group: id, on: 'points', uniform: uScale, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'displacement', order: 610 },
    ],
    chunks: [
      { stage: 'v.decl', order: 610, file: 'decl.vert.glsl' },
      { stage: 'v.displace', order: 610, file: 'melt.vert.glsl' },
    ],
  };
  const chunks = {
    'decl.vert.glsl': `uniform float ${uAmt}, ${uFlow}, ${uScale};\n`,
    'melt.vert.glsl': [
      `  if (${uAmt} > 0.0) {`,
      `    vec3 meltSample = vec3(p0.x * ${uScale}, p0.z * ${uScale}, time * ${uFlow} * 0.35);`,
      '    vec3 meltNoise = vnoise3(meltSample);',
      '    float dripWave = 0.5 + 0.5 * sin(p0.x * 5.0 + meltNoise.x * 3.14159 - time * 1.2);',
      `    float dropAmt = ${uAmt} * (0.25 + 0.75 * dripWave) * (0.6 + 0.4 * max(0.0, meltNoise.y));`,
      '    pos.y -= dropAmt;',
      '    pos.x += meltNoise.z * dropAmt * 0.18;',
      '  }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'waxmelt' };
}

function buildSolarize(id, title) {
  const uAmt = `${id}Amt`;
  const uThr = `${id}Thr`;
  const uHue = `${id}Hue`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'solarize', group: id, on: 'grade', uniform: uAmt, master: true, gates: true }),
      threshold: makeScalarParam({ def: 0.45, min: 0.05, max: 0.95, step: 0.01, label: 'fold point', group: id, on: 'grade', uniform: uThr, under: 'amount' }),
      hue: makeScalarParam({ def: 0.25, min: 0, max: 1, step: 0.01, label: 'tint', group: id, on: 'grade', uniform: uHue, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'post', order: 620 },
    ],
    chunks: [
      { stage: 'g.decl', order: 620, file: 'decl.grade.glsl' },
      { stage: 'g.body', order: 620, file: 'solarize.grade.glsl' },
    ],
  };
  const chunks = {
    'decl.grade.glsl': `    uniform float ${uAmt}, ${uThr}, ${uHue};\n`,
    'solarize.grade.glsl': [
      `      if (${uAmt} > 0.0) {`,
      '        vec3 clampedCol = clamp(col, 0.0, 1.0);',
      `        vec3 folded = abs(clampedCol - vec3(${uThr})) / max(0.05, max(${uThr}, 1.0 - ${uThr}));`,
      '        vec3 inverted = 1.0 - folded;',
      `        vec3 tinted = mix(inverted, inverted.brg, ${uHue});`,
      `        col = mix(col, tinted, ${uAmt});`,
      '      }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'solarize' };
}

function buildVortexTwist(id, title) {
  const uAmt = `${id}Amt`;
  const uTwist = `${id}Twist`;
  const uSpeed = `${id}Speed`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'vortex', group: id, on: 'points', uniform: uAmt, master: true }),
      twist: makeScalarParam({ def: 2.2, min: -6, max: 6, step: 0.1, label: 'twist rad', group: id, on: 'points', uniform: uTwist, under: 'amount' }),
      speed: makeScalarParam({ def: 0.6, min: 0, max: 4, step: 0.05, label: 'spin hz', group: id, on: 'points', uniform: uSpeed, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'displacement', order: 630 },
    ],
    chunks: [
      { stage: 'v.decl', order: 630, file: 'decl.vert.glsl' },
      { stage: 'v.displace', order: 630, file: 'vortex.vert.glsl' },
    ],
  };
  const chunks = {
    'decl.vert.glsl': `uniform float ${uAmt}, ${uTwist}, ${uSpeed};\n`,
    'vortex.vert.glsl': [
      `  if (${uAmt} > 0.0) {`,
      '    vec2 relXY = pos.xy - regionCentre.xy;',
      '    float rad = length(relXY);',
      `    float angle = ${uAmt} * ${uTwist} * (rad + 0.15 * abs(pos.z - regionCentre.z)) + time * ${uSpeed} * ${uAmt};`,
      '    float ca = cos(angle);',
      '    float sa = sin(angle);',
      '    vec2 spun = vec2(relXY.x * ca - relXY.y * sa, relXY.x * sa + relXY.y * ca);',
      '    pos.xy = regionCentre.xy + spun;',
      '  }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'vortextwist' };
}

function buildPulseRings(id, title) {
  const uAmt = `${id}Amt`;
  const uFreq = `${id}Freq`;
  const uSpeed = `${id}Speed`;
  const uHue = `${id}Hue`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'pulse rings', group: id, on: 'points', uniform: uAmt, master: true }),
      freq: makeScalarParam({ def: 3.5, min: 0.5, max: 12, step: 0.1, label: 'ring freq', group: id, on: 'points', uniform: uFreq, under: 'amount' }),
      speed: makeScalarParam({ def: 1.2, min: 0, max: 5, step: 0.05, label: 'speed hz', group: id, on: 'points', uniform: uSpeed, under: 'amount' }),
      hue: makeScalarParam({ def: 0, min: -3.14, max: 3.14, step: 0.02, label: 'hue rad', group: id, on: 'points', uniform: uHue, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'style', order: 640 },
    ],
    chunks: [
      { stage: 'f.decl', order: 640, file: 'decl.frag.glsl' },
      { stage: 'f.tone', order: 640, file: 'rings.frag.glsl' },
    ],
  };
  const chunks = {
    'decl.frag.glsl': `uniform float ${uAmt}, ${uFreq}, ${uSpeed}, ${uHue};\n`,
    'rings.frag.glsl': [
      `  if (${uAmt} > 0.0) {`,
      `    float ringPhase = fract(vDepth * ${uFreq} - time * ${uSpeed});`,
      '    float band = smoothstep(0.08, 0.0, abs(ringPhase - 0.5));',
      `    vec3 ringColor = hueSpin(vec3(0.32, 0.92, 0.88), ${uHue});`,
      `    col = mix(col, col + ringColor * 1.35, band * ${uAmt});`,
      '  }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'pulserings' };
}

function buildHologram(id, title) {
  const uAmt = `${id}Amt`;
  const uDensity = `${id}Density`;
  const uSpeed = `${id}Speed`;
  const uHue = `${id}Hue`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'hologram', group: id, on: 'points', uniform: uAmt, master: true }),
      density: makeScalarParam({ def: 48, min: 8, max: 160, step: 2, label: 'scan lines', group: id, on: 'points', uniform: uDensity, under: 'amount' }),
      speed: makeScalarParam({ def: 2.0, min: 0, max: 8, step: 0.1, label: 'shimmer hz', group: id, on: 'points', uniform: uSpeed, under: 'amount' }),
      hue: makeScalarParam({ def: 0, min: -3.14, max: 3.14, step: 0.02, label: 'hue rad', group: id, on: 'points', uniform: uHue, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'style', order: 650 },
    ],
    chunks: [
      { stage: 'f.decl', order: 650, file: 'decl.frag.glsl' },
      { stage: 'f.tone', order: 650, file: 'holo.frag.glsl' },
    ],
  };
  const chunks = {
    'decl.frag.glsl': `uniform float ${uAmt}, ${uDensity}, ${uSpeed}, ${uHue};\n`,
    'holo.frag.glsl': [
      `  if (${uAmt} > 0.0) {`,
      `    float scanWave = 0.55 + 0.45 * sin(vUv.y * ${uDensity} * 6.2831853 + time * ${uSpeed} * 4.0);`,
      `    vec3 holoBase = hueSpin(mix(vec3(0.18, 0.85, 0.96), vec3(0.74, 0.35, 0.98), clamp(vEdge + 0.25 * scanWave, 0.0, 1.0)), ${uHue});`,
      `    col = mix(col, holoBase * (0.65 + 0.7 * scanWave), ${uAmt});`,
      `    alpha *= mix(1.0, 0.6 + 0.4 * scanWave, ${uAmt});`,
      '  }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'hologram' };
}

function buildPrismScatter(id, title) {
  const uAmt = `${id}Amt`;
  const uSpread = `${id}Spread`;
  const uAngle = `${id}Angle`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'prism', group: id, on: 'grade', uniform: uAmt, master: true, gates: true }),
      spread: makeScalarParam({ def: 12, min: 1, max: 40, step: 1, label: 'spread px', group: id, on: 'grade', uniform: uSpread, under: 'amount' }),
      angle: makeScalarParam({ def: 0, min: -3.14, max: 3.14, step: 0.02, label: 'angle rad', group: id, on: 'grade', uniform: uAngle, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'post', order: 660 },
    ],
    chunks: [
      { stage: 'g.decl', order: 660, file: 'decl.grade.glsl' },
      { stage: 'g.body', order: 660, file: 'prism.grade.glsl' },
    ],
  };
  const chunks = {
    'decl.grade.glsl': `    uniform float ${uAmt}, ${uSpread}, ${uAngle};\n`,
    'prism.grade.glsl': [
      `      if (${uAmt} > 0.0) {`,
      '        vec2 radial = vUv - vec2(0.5);',
      `        float ca = cos(${uAngle});`,
      `        float sa = sin(${uAngle});`,
      '        vec2 dir = vec2(radial.x * ca - radial.y * sa, radial.x * sa + radial.y * ca);',
      `        vec2 stepUv = dir * texel * ${uSpread} * 2.0;`,
      '        vec3 prismCol = vec3(0.0);',
      '        prismCol.r = texture2D(tDiffuse, clamp(vUv + stepUv * 1.5, 0.0, 1.0)).r;',
      '        prismCol.g = texture2D(tDiffuse, clamp(vUv + stepUv * 0.25, 0.0, 1.0)).g;',
      '        prismCol.b = texture2D(tDiffuse, clamp(vUv - stepUv * 1.5, 0.0, 1.0)).b;',
      `        col = mix(col, prismCol, ${uAmt});`,
      '      }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'prismscatter' };
}

function buildKaleidoscope(id, title) {
  const uAmt = `${id}Amt`;
  const uFolds = `${id}Folds`;
  const uSpin = `${id}Spin`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'kaleidoscope', group: id, on: 'grade', uniform: uAmt, master: true, gates: true }),
      folds: makeScalarParam({ def: 6, min: 2, max: 16, step: 1, label: 'folds', group: id, on: 'grade', uniform: uFolds, under: 'amount' }),
      spin: makeScalarParam({ def: 0.2, min: -2, max: 2, step: 0.05, label: 'spin hz', group: id, on: 'grade', uniform: uSpin, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'post', order: 670 },
    ],
    chunks: [
      { stage: 'g.decl', order: 670, file: 'decl.grade.glsl' },
      { stage: 'g.body', order: 670, file: 'kaleido.grade.glsl' },
    ],
  };
  const chunks = {
    'decl.grade.glsl': `    uniform float ${uAmt}, ${uFolds}, ${uSpin};\n`,
    'kaleido.grade.glsl': [
      `      if (${uAmt} > 0.0) {`,
      '        vec2 centered = vUv - vec2(0.5);',
      '        float radius = length(centered);',
      `        float sector = 6.2831853 / max(2.0, ${uFolds});`,
      `        float theta = atan(centered.y, centered.x) + time * ${uSpin};`,
      '        theta = abs(mod(theta, sector) - sector * 0.5);',
      '        vec2 foldedUv = clamp(vec2(0.5) + vec2(cos(theta), sin(theta)) * radius, 0.0, 1.0);',
      '        vec3 mirrorCol = texture2D(tDiffuse, foldedUv).rgb;',
      `        col = mix(col, mirrorCol, ${uAmt});`,
      '      }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'kaleidoscope' };
}

function buildPixelDrift(id, title) {
  const uAmt = `${id}Amt`;
  const uSize = `${id}Size`;
  const uContrast = `${id}Contrast`;
  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'pixel drift', group: id, on: 'grade', uniform: uAmt, master: true, gates: true }),
      size: makeScalarParam({ def: 8, min: 2, max: 40, step: 1, label: 'cell px', group: id, on: 'grade', uniform: uSize, under: 'amount' }),
      contrast: makeScalarParam({ def: 1.15, min: 0.5, max: 2, step: 0.05, label: 'contrast', group: id, on: 'grade', uniform: uContrast, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'post', order: 680 },
    ],
    chunks: [
      { stage: 'g.decl', order: 680, file: 'decl.grade.glsl' },
      { stage: 'g.body', order: 680, file: 'pixel.grade.glsl' },
    ],
  };
  const chunks = {
    'decl.grade.glsl': `    uniform float ${uAmt}, ${uSize}, ${uContrast};\n`,
    'pixel.grade.glsl': [
      `      if (${uAmt} > 0.0) {`,
      `        vec2 blockStep = texel * max(1.0, ${uSize});`,
      '        vec2 snappedUv = clamp((floor(vUv / blockStep) + 0.5) * blockStep, 0.0, 1.0);',
      '        vec3 blockCol = texture2D(tDiffuse, snappedUv).rgb;',
      `        blockCol = max(vec3(0.0), (blockCol - 0.5) * ${uContrast} + 0.5);`,
      `        col = mix(col, blockCol, ${uAmt});`,
      '      }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'pixeldrift' };
}

function buildCustomSynth(id, title, promptText) {
  const h = hashString(promptText);
  const lower = promptText.toLowerCase();
  const isSpatial = /\b(wave|bend|float|warp|breathe|shake|stretch|expand|displace|ripple|bend|drift)\b/.test(lower);
  const isGrade = !isSpatial && /\b(glow|bloom|blur|lens|film|crt|poster|frame|vignette|mirror|retro|chromatic)\b/.test(lower);

  const uAmt = `${id}Amt`;
  const uRate = `${id}Rate`;
  const uBias = `${id}Bias`;

  if (isSpatial) {
    const axis = h % 3;
    const axisExpr = axis === 0 ? 'pos.x' : axis === 1 ? 'pos.y' : 'pos.z';
    const manifest = {
      format: MANIFEST_FORMAT,
      id,
      version: '1.0.0',
      title,
      params: {
        amount: makeScalarParam({ def: 0, min: 0, max: 0.4, step: 0.01, label: 'amount m', group: id, on: 'points', uniform: uAmt, master: true }),
        rate: makeScalarParam({ def: 1.5, min: 0, max: 6, step: 0.1, label: 'rate hz', group: id, on: 'points', uniform: uRate, under: 'amount' }),
        bias: makeScalarParam({ def: 2.0, min: 0.2, max: 8, step: 0.1, label: 'freq', group: id, on: 'points', uniform: uBias, under: 'amount' }),
      },
      panelGroups: [
        { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'displacement', order: 700 },
      ],
      chunks: [
        { stage: 'v.decl', order: 700, file: 'decl.vert.glsl' },
        { stage: 'v.displace', order: 700, file: 'synth.vert.glsl' },
      ],
    };
    const chunks = {
      'decl.vert.glsl': `uniform float ${uAmt}, ${uRate}, ${uBias};\n`,
      'synth.vert.glsl': [
        `  if (${uAmt} > 0.0) {`,
        `    float wavePhase = sin((p0.x + p0.y + p0.z) * ${uBias} + time * ${uRate} * 3.14159);`,
        `    ${axisExpr} += wavePhase * ${uAmt};`,
        '  }',
        '',
      ].join('\n'),
    };
    return { id, manifest, chunks, recipe: 'custom-spatial' };
  }

  const r = (0.25 + ((h & 0xff) / 255) * 0.7).toFixed(3);
  const g = (0.25 + (((h >>> 8) & 0xff) / 255) * 0.7).toFixed(3);
  const b = (0.25 + (((h >>> 16) & 0xff) / 255) * 0.7).toFixed(3);

  if (isGrade) {
    const manifest = {
      format: MANIFEST_FORMAT,
      id,
      version: '1.0.0',
      title,
      params: {
        amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'amount', group: id, on: 'grade', uniform: uAmt, master: true, gates: true }),
        rate: makeScalarParam({ def: 1.0, min: 0, max: 5, step: 0.05, label: 'pulse hz', group: id, on: 'grade', uniform: uRate, under: 'amount' }),
        bias: makeScalarParam({ def: 0.5, min: 0, max: 1, step: 0.01, label: 'mix bias', group: id, on: 'grade', uniform: uBias, under: 'amount' }),
      },
      panelGroups: [
        { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'post', order: 700 },
      ],
      chunks: [
        { stage: 'g.decl', order: 700, file: 'decl.grade.glsl' },
        { stage: 'g.body', order: 700, file: 'synth.grade.glsl' },
      ],
    };
    const chunks = {
      'decl.grade.glsl': `    uniform float ${uAmt}, ${uRate}, ${uBias};\n`,
      'synth.grade.glsl': [
        `      if (${uAmt} > 0.0) {`,
        '        float luma = dot(col, vec3(0.299, 0.587, 0.114));',
        `        float pulse = 0.85 + 0.15 * sin(time * ${uRate} * 6.2831853 + vUv.y * 6.2831853);`,
        `        vec3 wash = vec3(${r}, ${g}, ${b}) * mix(luma, 1.0 - luma, ${uBias}) * pulse;`,
        `        col = mix(col, wash, ${uAmt});`,
        '      }',
        '',
      ].join('\n'),
    };
    return { id, manifest, chunks, recipe: 'custom-grade' };
  }

  const manifest = {
    format: MANIFEST_FORMAT,
    id,
    version: '1.0.0',
    title,
    params: {
      amount: makeScalarParam({ def: 0, min: 0, max: 1, step: 0.01, label: 'amount', group: id, on: 'points', uniform: uAmt, master: true }),
      rate: makeScalarParam({ def: 1.0, min: 0, max: 6, step: 0.05, label: 'rate hz', group: id, on: 'points', uniform: uRate, under: 'amount' }),
      bias: makeScalarParam({ def: 0.5, min: 0, max: 1, step: 0.01, label: 'depth bias', group: id, on: 'points', uniform: uBias, under: 'amount' }),
    },
    panelGroups: [
      { key: id, label: title, tab: 'look', lookgroup: true, collapses: true, after: 'style', order: 700 },
    ],
    chunks: [
      { stage: 'f.decl', order: 700, file: 'decl.frag.glsl' },
      { stage: 'f.tone', order: 700, file: 'synth.frag.glsl' },
    ],
  };
  const chunks = {
    'decl.frag.glsl': `uniform float ${uAmt}, ${uRate}, ${uBias};\n`,
    'synth.frag.glsl': [
      `  if (${uAmt} > 0.0) {`,
      `    float shimmer = 0.5 + 0.5 * sin(vDepth * 4.0 + time * ${uRate} * 3.14159);`,
      `    vec3 toneTint = vec3(${r}, ${g}, ${b}) * mix(0.6 + 0.6 * shimmer, 1.0 - t, ${uBias});`,
      `    col = mix(col, toneTint, ${uAmt});`,
      '  }',
      '',
    ].join('\n'),
  };
  return { id, manifest, chunks, recipe: 'custom-tone' };
}

/**
 * Deterministic offline prompt-to-effect package synthesizer.
 * Every produced `{ id, manifest, chunks }` package satisfies `server/effect-door.js` and `assembleShaders`.
 */
export function synthesizeEffectFromPrompt(promptText, existingIds = []) {
  const prompt = String(promptText || '').trim();
  const lower = prompt.toLowerCase();

  if (/\b(wax\s*melt|waxmelt|melt|drip|droop|gravity)\b/.test(lower)) {
    const id = uniqueEffectId('waxmelt', existingIds);
    return buildWaxMelt(id, titleFromPrompt(prompt, 'Wax Melt'));
  }
  if (/\b(solarize|sabattier|invert|negative)\b/.test(lower)) {
    const id = uniqueEffectId('solarize', existingIds);
    return buildSolarize(id, titleFromPrompt(prompt, 'Solarize'));
  }
  if (/\b(vortex\s*twist|vortextwist|vortex|swirl|spiral|tornado|twist)\b/.test(lower)) {
    const id = uniqueEffectId('vortextwist', existingIds);
    return buildVortexTwist(id, titleFromPrompt(prompt, 'Vortex Twist'));
  }
  if (/\b(pulse\s*rings|pulserings|sonar|radar|rings|echo)\b/.test(lower)) {
    const id = uniqueEffectId('pulserings', existingIds);
    return buildPulseRings(id, titleFromPrompt(prompt, 'Pulse Rings'));
  }
  if (/\b(hologram\s*shimmer|hologram|holo|iridescent|cyber)\b/.test(lower)) {
    const id = uniqueEffectId('hologram', existingIds);
    return buildHologram(id, titleFromPrompt(prompt, 'Hologram'));
  }
  if (/\b(prism\s*scatter|prismscatter|prism|dispersion|rainbow)\b/.test(lower)) {
    const id = uniqueEffectId('prismscatter', existingIds);
    return buildPrismScatter(id, titleFromPrompt(prompt, 'Prism Scatter'));
  }
  if (/\b(kaleidoscope|kaleido|mandala|symmetry)\b/.test(lower)) {
    const id = uniqueEffectId('kaleidoscope', existingIds);
    return buildKaleidoscope(id, titleFromPrompt(prompt, 'Kaleidoscope'));
  }
  if (/\b(pixel\s*drift|pixeldrift|quantize|mosaic|blocks|lofi|lo-fi)\b/.test(lower)) {
    const id = uniqueEffectId('pixeldrift', existingIds);
    return buildPixelDrift(id, titleFromPrompt(prompt, 'Pixel Drift'));
  }

  const baseId = sanitizeId(prompt.split(/\s+/).slice(0, 2).join('') || 'customfx');
  const id = uniqueEffectId(baseId, existingIds);
  return buildCustomSynth(id, titleFromPrompt(prompt, 'Custom Effect'), prompt || 'custom');
}

const LAB_STYLES = `
.effect-lab-backdrop {
  position: fixed; inset: 0; z-index: 60;
  display: flex; align-items: center; justify-content: center;
  background: rgba(5, 7, 10, 0.78);
}
.effect-lab-backdrop[hidden] { display: none; }
.effect-lab {
  width: min(1040px, calc(100vw - 32px));
  height: min(720px, calc(100vh - 32px));
  display: flex; flex-direction: column;
  background: var(--paper-1, #0d1014);
  color: var(--ink, #e8ecf1);
  border: 1px solid var(--line-2, rgba(255,255,255,0.2));
  font: 12px/1.45 "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
.effect-lab-head, .effect-lab-prompt, .effect-lab-foot {
  display: flex; align-items: center; gap: 8px; padding: 8px 12px;
  border-bottom: 1px solid var(--line, rgba(255,255,255,0.1));
}
.effect-lab-foot { border-bottom: 0; border-top: 1px solid var(--line, rgba(255,255,255,0.1)); }
.effect-lab-title { font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; margin-right: auto; }
.effect-lab-body { flex: 1 1 auto; min-height: 0; display: flex; }
.effect-lab-list {
  width: 210px; flex: none; overflow-y: auto;
  border-right: 1px solid var(--line, rgba(255,255,255,0.1));
  background: var(--paper-2, #151920);
}
.effect-lab-item {
  width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 6px;
  padding: 6px 10px; border: 0; border-bottom: 1px solid var(--line, rgba(255,255,255,0.08));
  background: transparent; color: var(--ink, #e8ecf1); text-align: left; font: inherit; cursor: pointer;
}
.effect-lab-item[data-active="true"] { background: var(--accent-low, rgba(90,209,196,0.14)); color: var(--accent, #5ad1c4); }
.effect-lab-tag { color: var(--faint, #828c99); font-size: 10px; }
.effect-lab-editor { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.effect-lab-tabs {
  display: flex; align-items: center; gap: 2px; padding: 4px 8px 0; overflow-x: auto;
  border-bottom: 1px solid var(--line, rgba(255,255,255,0.1));
  background: var(--paper-2, #151920);
}
.effect-lab-tab {
  padding: 5px 10px; border: 1px solid transparent; border-bottom: 0;
  background: transparent; color: var(--dim, #7d8794); font: inherit; cursor: pointer;
}
.effect-lab-tab[data-active="true"] {
  background: var(--paper-1, #0d1014); color: var(--ink, #e8ecf1);
  border-color: var(--line, rgba(255,255,255,0.1));
}
.effect-lab-code {
  flex: 1 1 auto; width: 100%; min-height: 0; resize: none; border: 0; padding: 10px 12px;
  background: var(--bg, #05070a); color: var(--ink, #e8ecf1); font: 12px/1.5 inherit; outline: none;
}
.effect-lab-input {
  flex: 1 1 auto; padding: 5px 8px;
  background: var(--bg, #05070a); color: var(--ink, #e8ecf1);
  border: 1px solid var(--line-2, rgba(255,255,255,0.2)); font: inherit;
}
.effect-lab-btn {
  padding: 5px 10px; border: 1px solid var(--line-2, rgba(255,255,255,0.2));
  background: var(--paper-3, #1e232b); color: var(--ink, #e8ecf1); font: inherit; cursor: pointer;
}
.effect-lab-btn[data-primary="true"] { border-color: var(--accent, #5ad1c4); color: var(--accent, #5ad1c4); }
.effect-lab-btn[data-danger="true"] { border-color: var(--red, #cc3333); color: var(--red, #cc3333); }
.effect-lab-btn:disabled { opacity: 0.4; cursor: default; }
.effect-lab-status { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--dim, #7d8794); font-size: 11px; }
.effect-lab-status[data-state="error"] { color: var(--warn, #f0b04a); }
.effect-lab-status[data-state="ok"] { color: var(--accent, #5ad1c4); }
`;

function ensureStyles(doc) {
  if (!doc || doc.getElementById('effect-lab-styles')) return;
  const style = doc.createElement('style');
  style.id = 'effect-lab-styles';
  style.textContent = LAB_STYLES;
  doc.head?.appendChild(style);
}

/**
 * In-browser Effect Lab dialog for inspecting, forking, editing, synthesizing, and hot-loading
 * Braindance GLSL effect packages against `/effects`.
 */
export function createEffectLabDialog(ctx = {}) {
  const doc = ctx.document ?? globalThis.document;
  const fetchFn = ctx.fetch ?? globalThis.fetch?.bind(globalThis);
  const onHotload = typeof ctx.onHotload === 'function' ? ctx.onHotload : () => {};
  const promptEndpoint = typeof ctx.promptEndpoint === 'string' && ctx.promptEndpoint.trim() ? ctx.promptEndpoint.trim() : null;

  ensureStyles(doc);

  const backdrop = doc.createElement('div');
  backdrop.className = 'effect-lab-backdrop';
  backdrop.hidden = true;

  const panel = doc.createElement('div');
  panel.className = 'effect-lab';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Effect Lab');

  const head = doc.createElement('div');
  head.className = 'effect-lab-head';
  const titleEl = doc.createElement('span');
  titleEl.className = 'effect-lab-title';
  titleEl.textContent = 'Effect Lab';
  const idInput = doc.createElement('input');
  idInput.className = 'effect-lab-input';
  idInput.style.maxWidth = '180px';
  idInput.placeholder = 'effect id';
  idInput.setAttribute('aria-label', 'Effect id');
  const forkBtn = doc.createElement('button');
  forkBtn.type = 'button';
  forkBtn.className = 'effect-lab-btn';
  forkBtn.textContent = 'Fork';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'effect-lab-btn';
  closeBtn.textContent = 'Close';
  head.append(titleEl, idInput, forkBtn, closeBtn);

  const promptRow = doc.createElement('div');
  promptRow.className = 'effect-lab-prompt';
  const promptInput = doc.createElement('input');
  promptInput.className = 'effect-lab-input';
  promptInput.placeholder = 'wax melt, solarize, vortex twist, pulse rings, hologram, prism scatter';
  promptInput.setAttribute('aria-label', 'Effect prompt');
  const synthBtn = doc.createElement('button');
  synthBtn.type = 'button';
  synthBtn.className = 'effect-lab-btn';
  synthBtn.textContent = 'Synthesize';
  promptRow.append(promptInput, synthBtn);

  const body = doc.createElement('div');
  body.className = 'effect-lab-body';
  const listEl = doc.createElement('div');
  listEl.className = 'effect-lab-list';
  const editorWrap = doc.createElement('div');
  editorWrap.className = 'effect-lab-editor';
  const tabsEl = doc.createElement('div');
  tabsEl.className = 'effect-lab-tabs';
  const codeEl = doc.createElement('textarea');
  codeEl.className = 'effect-lab-code';
  codeEl.spellcheck = false;
  codeEl.setAttribute('aria-label', 'Shader and manifest source');
  editorWrap.append(tabsEl, codeEl);
  body.append(listEl, editorWrap);

  const foot = doc.createElement('div');
  foot.className = 'effect-lab-foot';
  const statusEl = doc.createElement('div');
  statusEl.className = 'effect-lab-status';
  const deleteBtn = doc.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'effect-lab-btn';
  deleteBtn.dataset.danger = 'true';
  deleteBtn.textContent = 'Delete user copy';
  deleteBtn.disabled = true;
  const hotloadBtn = doc.createElement('button');
  hotloadBtn.type = 'button';
  hotloadBtn.className = 'effect-lab-btn';
  hotloadBtn.dataset.primary = 'true';
  hotloadBtn.textContent = 'Hot-Load';
  foot.append(statusEl, deleteBtn, hotloadBtn);

  panel.append(head, promptRow, body, foot);
  backdrop.append(panel);
  (ctx.mount ?? doc.body)?.appendChild(backdrop);

  let effects = [];
  let activeId = null;
  let activeBuiltin = true;
  let activeTab = 'manifest.json';
  const files = new Map();

  function setStatus(text, state = '') {
    statusEl.textContent = text;
    if (state) statusEl.dataset.state = state;
    else delete statusEl.dataset.state;
  }

  function renderList() {
    listEl.replaceChildren();
    for (const item of effects) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'effect-lab-item';
      btn.dataset.active = String(item.id === activeId);
      const label = doc.createElement('span');
      label.textContent = item.id;
      const tag = doc.createElement('span');
      tag.className = 'effect-lab-tag';
      tag.textContent = item.builtin ? 'built-in' : 'user';
      btn.append(label, tag);
      btn.addEventListener('click', () => { loadEffect(item.id); });
      listEl.appendChild(btn);
    }
  }

  function renderTabs() {
    tabsEl.replaceChildren();
    const names = [...files.keys()];
    if (!names.includes(activeTab)) activeTab = names[0] ?? 'manifest.json';
    for (const name of names) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'effect-lab-tab';
      btn.dataset.active = String(name === activeTab);
      btn.textContent = name;
      btn.addEventListener('click', () => {
        files.set(activeTab, codeEl.value);
        activeTab = name;
        codeEl.value = files.get(activeTab) ?? '';
        renderTabs();
      });
      tabsEl.appendChild(btn);
    }
    codeEl.value = files.get(activeTab) ?? '';
  }

  function loadDraft(pkg, { builtin = false } = {}) {
    activeId = pkg.id;
    activeBuiltin = builtin;
    idInput.value = pkg.id;
    files.clear();
    files.set('manifest.json', `${JSON.stringify(pkg.manifest, null, 2)}\n`);
    for (const [name, text] of Object.entries(pkg.chunks ?? {})) {
      files.set(name, text);
    }
    activeTab = 'manifest.json';
    deleteBtn.disabled = builtin || !effects.some((e) => e.id === pkg.id && !e.builtin);
    renderList();
    renderTabs();
  }

  async function refresh() {
    if (!fetchFn) {
      setStatus('Fetch unavailable', 'error');
      return [];
    }
    try {
      const res = await fetchFn('/effects');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `GET /effects failed (${res.status})`);
      effects = Array.isArray(data.effects) ? data.effects : [];
      renderList();
      if (!activeId && effects.length) await loadEffect(effects[0].id);
      return effects;
    } catch (err) {
      setStatus(err.message, 'error');
      return [];
    }
  }

  async function loadEffect(id) {
    if (!fetchFn) return null;
    try {
      const res = await fetchFn(`/effects/${encodeURIComponent(id)}`);
      const pkg = await res.json();
      if (!res.ok) throw new Error(pkg.error || `GET /effects/${id} failed (${res.status})`);
      const chunks = {};
      for (const c of pkg.manifest?.chunks ?? []) {
        const fRes = await fetchFn(`/effects/${encodeURIComponent(id)}/file/${encodeURIComponent(c.file)}`);
        if (!fRes.ok) throw new Error(`GET /effects/${id}/file/${c.file} failed (${fRes.status})`);
        chunks[c.file] = await fRes.text();
      }
      loadDraft({ id: pkg.id, manifest: pkg.manifest, chunks }, { builtin: Boolean(pkg.builtin) });
      setStatus(`${pkg.id} (${pkg.builtin ? 'built-in' : 'user'})`, '');
      return { id: pkg.id, manifest: pkg.manifest, chunks };
    } catch (err) {
      setStatus(err.message, 'error');
      return null;
    }
  }

  function forkCurrent() {
    files.set(activeTab, codeEl.value);
    const rawManifest = files.get('manifest.json') ?? '{}';
    let manifest;
    try {
      manifest = JSON.parse(rawManifest);
    } catch (err) {
      setStatus(`manifest.json parse error: ${err.message}`, 'error');
      return;
    }
    const targetId = sanitizeId(idInput.value.trim() || manifest.id || activeId || 'forkedfx');
    manifest.id = targetId;
    files.set('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
    activeId = targetId;
    activeBuiltin = false;
    idInput.value = targetId;
    renderTabs();
    setStatus(`Forked ${targetId} — edit and Hot-Load`, '');
  }

  async function synthesize() {
    const prompt = promptInput.value.trim();
    const existingIds = effects.map((e) => e.id);
    if (promptEndpoint && fetchFn) {
      try {
        setStatus('Synthesizing via endpoint…', '');
        const res = await fetchFn(promptEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt, existingIds }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Prompt endpoint failed (${res.status})`);
        if (data?.id && data?.manifest && data?.chunks) {
          loadDraft(data, { builtin: false });
          setStatus(`Synthesized ${data.id}`, 'ok');
          return;
        }
      } catch (err) {
        setStatus(`Endpoint fallback (${err.message})`, 'error');
      }
    }
    const pkg = synthesizeEffectFromPrompt(prompt, existingIds);
    loadDraft(pkg, { builtin: false });
    setStatus(`Synthesized ${pkg.id} (${pkg.recipe})`, 'ok');
  }

  async function hotload() {
    if (!fetchFn) return;
    files.set(activeTab, codeEl.value);
    let manifest;
    try {
      manifest = JSON.parse(files.get('manifest.json') ?? '');
    } catch (err) {
      setStatus(`manifest.json parse error: ${err.message}`, 'error');
      return;
    }
    const targetId = idInput.value.trim() || manifest.id || activeId;
    if (!targetId) {
      setStatus('Effect id is required', 'error');
      return;
    }
    manifest.id = targetId;
    const chunks = {};
    for (const [name, text] of files) {
      if (name !== 'manifest.json') chunks[name] = text;
    }
    setStatus(`Validating ${targetId}…`, '');
    try {
      const res = await fetchFn(`/effects/${encodeURIComponent(targetId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manifest, chunks }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || `PUT /effects/${targetId} failed (${res.status})`, 'error');
        return;
      }
      await refresh();
      await loadEffect(targetId);
      try {
        await onHotload(data);
        setStatus(`Hot-loaded ${targetId}`, 'ok');
      } catch (linkErr) {
        setStatus(`Link error: ${linkErr.message}`, 'error');
      }
    } catch (err) {
      setStatus(err.message, 'error');
    }
  }

  async function deleteUserCopy() {
    if (!fetchFn || !activeId) return;
    try {
      const res = await fetchFn(`/effects/${encodeURIComponent(activeId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || `DELETE /effects/${activeId} failed (${res.status})`, 'error');
        return;
      }
      const deletedId = activeId;
      activeId = null;
      await refresh();
      if (effects.some((e) => e.id === deletedId)) await loadEffect(deletedId);
      await onHotload(data);
      setStatus(`Removed user copy of ${deletedId}`, 'ok');
    } catch (err) {
      setStatus(err.message, 'error');
    }
  }

  codeEl.addEventListener('input', () => { files.set(activeTab, codeEl.value); });
  forkBtn.addEventListener('click', forkCurrent);
  synthBtn.addEventListener('click', synthesize);
  promptInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') synthesize(); });
  hotloadBtn.addEventListener('click', hotload);
  deleteBtn.addEventListener('click', deleteUserCopy);
  closeBtn.addEventListener('click', () => { backdrop.hidden = true; });
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.hidden = true; });

  return {
    element: backdrop,
    open: async () => {
      backdrop.hidden = false;
      await refresh();
    },
    close: () => { backdrop.hidden = true; },
    refresh,
    loadEffect,
    destroy: () => { backdrop.remove(); },
  };
}
