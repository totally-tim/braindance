// Creative Studio coordinator wiring all six creative axes into Braindance's web shell:
// Look Morph Pad + Look Breeder, Camera Choreography, Live Perform (Gamepad, Phone Remote,
// WebMIDI, Depth Telekinesis), 4D Time (Time Remap, Ghost Guide, Time Sculpture),
// Geometry & Audio (Scanline Ribbons, Kinetic Particles, Live Mic VJ, Multi-Band Patchbay,
// Room Sonifier), Effect Lab, Stereo 3D View, and Spatial Exports (.html, .ply, .glb).

import { DEPTH_H, DEPTH_W } from './format.js';
import { readAudioWav } from './audio-source.js';
import { FRAMING_DEFAULTS } from './crop-box.js';
import { createMorphPad, createLookBreeder } from './look-morph.js';
import { createChoreoControls } from './camera-choreo.js';
import {
  createGamepadController,
  createCameraPassRecorder,
  createRemotePoseReceiver,
} from './perform-camera.js';
import { createMidiManager, midiCurveAt } from './midi-perform.js';
import { createTelekinesisTracker } from './telekinesis.js';
import { createPerformPanel } from './perform-panel.js';
import {
  makeBulletTimeFreeze,
  makeReverseRamp,
  timeRemapSpeedAt,
  validateTimeRemap,
} from './time-remap.js';
import {
  createGhostGuide,
  createGhostGuideControls,
  buildEditorPairUrl,
} from './ghost-guide.js';
import {
  createTimeSculpture,
  createTimeSculptureControls,
} from './time-sculpture.js';
import { createRibbonOverlay, RIBBON_DEFAULTS } from './ribbons.js';
import { createKineticParticles, KINETIC_DEFAULTS } from './kinetic-particles.js';
import {
  AUDIO_BAND_NAMES,
  MAPPING_CURVES,
  analyseMultiBand,
  detectOnsetTimes,
  checkMappings,
  bandLevelsAt,
  evaluateMappings,
} from './audio-bands.js';
import { createLiveAudioAnalyser } from './live-audio.js';
import {
  SONIFY_SCALES,
  computeDepthAudioFeatures,
  createRoomSonifier,
} from './sonify.js';
import { createEffectLabDialog } from './effect-lab.js';
import {
  STEREO_MODES,
  STEREO_DEFAULTS,
  createStereoView,
} from './stereo-view.js';
import {
  extractSculptedPoints,
  encodePly,
  encodeGlb,
} from './mesh-export.js';
import { buildPostcardHtml } from './postcard-export.js';

const STEREO_LABELS = Object.freeze({
  off: 'Off',
  anaglyph: 'Anaglyph',
  sbs: 'Side-by-side',
  crosseye: 'Cross-eye',
});

const RIBBON_COLOR_MODES = Object.freeze(['cyan', 'depth', 'rgb', 'crimson']);

/** Extracts RGBA pixels from an ImageBitmap, canvas, or typed array into a Uint8Array. */
export function extractColorRgba(image, width = DEPTH_W, height = DEPTH_H, scratch = {}) {
  if (!image) return null;
  const needed = width * height * 4;
  if (image instanceof Uint8Array || image instanceof Uint8ClampedArray) {
    return image.length >= needed ? new Uint8Array(image.buffer, image.byteOffset, needed) : null;
  }
  if (typeof document === 'undefined') return null;
  if (!scratch.canvas) {
    scratch.canvas = document.createElement('canvas');
    scratch.canvas.width = width;
    scratch.canvas.height = height;
    scratch.ctx = scratch.canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!scratch.ctx) return null;
  if (scratch.canvas.width !== width || scratch.canvas.height !== height) {
    scratch.canvas.width = width;
    scratch.canvas.height = height;
  }
  try {
    scratch.ctx.clearRect(0, 0, width, height);
    scratch.ctx.drawImage(image, 0, 0, width, height);
    const data = scratch.ctx.getImageData(0, 0, width, height).data;
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } catch {
    return null;
  }
}

/**
 * Merges generated camera keys into an existing camera track, replacing keys within the
 * generated time span while preserving keys outside it and keeping quaternions hemisphere-aligned.
 */
export function mergeCameraKeys(existingKeys, generatedKeys) {
  const existing = Array.isArray(existingKeys) ? existingKeys : [];
  const generated = Array.isArray(generatedKeys) ? generatedKeys : [];
  if (generated.length === 0) return existing.map((k) => ({ ...k }));
  const sortedGen = [...generated].sort((a, b) => a.t - b.t);
  const lo = sortedGen[0].t - 1e-3;
  const hi = sortedGen[sortedGen.length - 1].t + 1e-3;
  const kept = existing.filter((k) => k.t < lo || k.t > hi);
  const combined = [...kept, ...sortedGen].sort((a, b) => a.t - b.t);
  for (let i = 1; i < combined.length; i++) {
    const prev = combined[i - 1]?.value?.quaternion;
    const cur = combined[i]?.value?.quaternion;
    if (!Array.isArray(prev) || !Array.isArray(cur)) continue;
    const dot = prev[0] * cur[0] + prev[1] * cur[1] + prev[2] * cur[2] + prev[3] * cur[3];
    if (dot < 0) {
      combined[i] = {
        ...combined[i],
        value: {
          ...combined[i].value,
          quaternion: [-cur[0], -cur[1], -cur[2], -cur[3]],
        },
      };
    }
  }
  return combined;
}

/** Resolves a safe download filename for spatial exports (.html, .ply, .glb). */
export function resolveSpatialExportName(rawName, fallbackTakeId, ext) {
  const cleanExt = String(ext ?? '').replace(/^\.+/, '').toLowerCase();
  const seed = String(rawName ?? '').trim() || String(fallbackTakeId ?? '').trim() || 'braindance';
  const stripped = seed
    .replace(/\.(html|ply|glb|mp4|mov|png)$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'braindance';
  return cleanExt ? `${stripped}.${cleanExt}` : stripped;
}

/** Normalizes Braindance framing registry values into a spatial crop descriptor. */
export function buildSpatialCrop(values = {}) {
  return {
    crop: Boolean(values.crop ?? true),
    near: Number.isFinite(values.nearClip) ? values.nearClip : FRAMING_DEFAULTS.near,
    far: Number.isFinite(values.farClip) ? values.farClip : FRAMING_DEFAULTS.far,
    left: Number.isFinite(values.cropL) ? values.cropL : FRAMING_DEFAULTS.left,
    right: Number.isFinite(values.cropR) ? values.cropR : FRAMING_DEFAULTS.right,
    bottom: Number.isFinite(values.cropB) ? values.cropB : FRAMING_DEFAULTS.bottom,
    top: Number.isFinite(values.cropT) ? values.cropT : FRAMING_DEFAULTS.top,
  };
}

function makeSection(doc, id, title, open = false) {
  const details = doc.createElement('details');
  details.className = 'play-section';
  details.id = id;
  if (open) details.open = true;
  const summary = doc.createElement('summary');
  summary.textContent = title;
  const body = doc.createElement('div');
  body.className = 'play-body';
  details.append(summary, body);
  return { details, body };
}

function triggerDownload(doc, blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Mounts and coordinates all six creative axes inside Braindance's web shell.
 */
export function createCreativeStudio(ctx = {}) {
  const doc = ctx.document ?? globalThis.document;
  const editing = Boolean(ctx.editing);
  const fetchFn = ctx.fetch ?? globalThis.fetch?.bind(globalThis);
  const say = typeof ctx.say === 'function' ? ctx.say : () => {};
  const requestRepaint = typeof ctx.requestRepaint === 'function' ? ctx.requestRepaint : () => {};

  const playGroup = doc?.getElementById('playGroup') ?? null;
  const choreoMount = doc?.getElementById('cameraChoreoMount') ?? null;
  const menuEffectLab = doc?.getElementById('menuEffectLab') ?? null;
  const menuStereo = doc?.getElementById('menuStereo') ?? null;
  const btnPostcard = doc?.getElementById('tExportPostcard') ?? null;
  const btnPly = doc?.getElementById('tExportPly') ?? null;
  const btnGlb = doc?.getElementById('tExportGlb') ?? null;

  const rgbaScratch = {};
  let lastTickMs = performance.now();
  let lastDepthRef = null;
  let lastRecordedTakeId = null;
  let wasRecording = false;
  let recordedMidiCurves = {};

  // Cached preset catalog for Morph Pad (loaded from /presets).
  let presetList = [];
  let presetsLoading = false;

  // Cached multi-band audio analysis keyed by audio hash + conditioning.
  let audioCacheKey = '';
  let multiBand = null;
  let multiBandOnsets = [];
  let audioLoading = false;

  // Live audio + multi-band patchbay state.
  let liveMappings = [];
  let trackMappings = [];
  let activeModulatedParams = new Set();

  // Ribbon + particle + sonifier UI options.
  const ribbonOpts = Object.assign({}, RIBBON_DEFAULTS);
  const particleOpts = Object.assign({}, KINETIC_DEFAULTS);
  let sonifyEnabled = false;
  let prevSonifyDepth = null;

  const getParamSpecsObj = () => (typeof ctx.getParamSpecs === 'function' ? (ctx.getParamSpecs() ?? {}) : {});
  const getLookParamList = () => Object.entries(getParamSpecsObj())
    .filter(([, spec]) => spec && spec.kind === 'scalar' && spec.tag === 'look')
    .map(([id, spec]) => ({ id, min: spec.min, max: spec.max, step: spec.step ?? 0, label: spec.label ?? id }));

  const getEffectParamList = () => getLookParamList().filter((p) => p.id.includes('.'));

  // ── Stereo 3D View ────────────────────────────────────────────────────────
  const stereoView = ctx.renderer && ctx.scene
    ? createStereoView(ctx.renderer, ctx.scene, STEREO_DEFAULTS)
    : null;

  const paintStereoMenu = () => {
    if (!menuStereo || !stereoView) return;
    const label = STEREO_LABELS[stereoView.getMode()] ?? stereoView.getMode();
    const span = menuStereo.querySelector('span');
    if (span) span.textContent = `Stereo 3D: ${label}`;
    else menuStereo.textContent = `Stereo 3D: ${label}`;
  };

  if (menuStereo && stereoView) {
    paintStereoMenu();
    menuStereo.addEventListener('click', () => {
      const idx = STEREO_MODES.indexOf(stereoView.getMode());
      const next = STEREO_MODES[(idx + 1) % STEREO_MODES.length];
      stereoView.setMode(next);
      paintStereoMenu();
      ctx.closeMenus?.();
      requestRepaint();
    });
  }

  // ── Effect Lab Dialog ─────────────────────────────────────────────────────
  const effectLab = doc
    ? createEffectLabDialog({
        document: doc,
        fetch: fetchFn,
        onHotload: async () => {
          await ctx.onEffectsHotload?.();
        },
      })
    : null;

  if (menuEffectLab && effectLab) {
    menuEffectLab.addEventListener('click', () => {
      ctx.closeMenus?.();
      effectLab.open();
    });
  }

  // ── Multi-band Audio Analysis Cache (shared by Choreography + Patchbay) ──
  const refreshAudioBands = async () => {
    const clip = ctx.getAudioClip?.() ?? null;
    if (!clip || !clip.hash) {
      audioCacheKey = '';
      multiBand = null;
      multiBandOnsets = [];
      return null;
    }
    const nextKey = JSON.stringify([clip.hash, clip.duration, clip.conditioning ?? null]);
    if (nextKey === audioCacheKey && multiBand) return multiBand;
    if (audioLoading || !fetchFn) return multiBand;
    audioLoading = true;
    try {
      const res = await fetchFn(`/audio/${encodeURIComponent(clip.hash)}`);
      if (!res.ok) return null;
      const pcm = readAudioWav(new Uint8Array(await res.arrayBuffer()));
      multiBand = analyseMultiBand(pcm, clip.conditioning ?? {});
      multiBandOnsets = detectOnsetTimes(multiBand.onset, 0.35, 0.08);
      audioCacheKey = nextKey;
      return multiBand;
    } catch {
      return null;
    } finally {
      audioLoading = false;
    }
  };

  // ── Camera Choreography (mounted in Camera tab) ───────────────────────────
  const commitGeneratedCameraKeys = (keys) => {
    if (!Array.isArray(keys) || keys.length === 0) return;
    const merged = mergeCameraKeys(ctx.getCameraKeys?.() ?? [], keys);
    ctx.commitCameraKeys?.(merged);
  };

  const choreoControls = choreoMount
    ? createChoreoControls({
        container: choreoMount,
        getCenter: () => ctx.getOrbitTarget?.() ?? [0, 0, -2],
        getCurrentPose: () => ctx.getCameraPose?.() ?? {
          position: [0, 0.15, 0.5],
          quaternion: [0, 0, 0, 1],
          fov: 50,
        },
        getPlayheadSec: () => ctx.getProgramSec?.() ?? 0,
        getBeatTimesSec: () => {
          const clip = ctx.getAudioClip?.() ?? null;
          if (!clip || multiBandOnsets.length === 0) return [];
          const start = Number.isFinite(clip.start) ? clip.start : 0;
          return multiBandOnsets.map((sec) => start + sec);
        },
        applyKeys: (keys) => {
          commitGeneratedCameraKeys(keys);
          say(`${keys.length} choreography keys added`);
        },
      })
    : null;

  // ── Perform Controllers (Gamepad, Remote, MIDI, Telekinesis) ──────────────
  const gamepad = createGamepadController();
  const cameraRecorder = createCameraPassRecorder();
  const remote = createRemotePoseReceiver({
    onCommand: (cmd) => {
      if (cmd === 'play' || cmd === 'pause' || cmd === 'togglePlay') ctx.togglePlay?.();
      else if (cmd === 'mark') ctx.triggerMark?.();
      else if (cmd === 'record') ctx.toggleRecord?.();
    },
    onStatus: () => { performPanel?.paint(); },
  });

  const midi = createMidiManager({
    onParamChange: (id, value) => {
      ctx.setParam?.(id, value, { commit: false });
      requestRepaint();
    },
    onPresetTrigger: (presetName) => {
      if (presetName) void ctx.applyPresetByName?.(presetName);
    },
    onBindingsChange: () => { performPanel?.paint(); },
    onStatus: () => { performPanel?.paint(); },
    getCurrentTime: () => ctx.getProgramSec?.() ?? 0,
  });

  const telekinesis = createTelekinesisTracker();

  // ── 3D Overlays: Ribbons, Kinetic Particles, Time Sculpture, Ghost Guide ──
  const ribbonOverlay = ctx.scene ? createRibbonOverlay(ctx.scene) : null;
  const kineticParticles = ctx.scene ? createKineticParticles(ctx.scene) : null;
  const timeSculpture = editing && ctx.scene ? createTimeSculpture({ scene: ctx.scene }) : null;
  const ghostGuide = !editing && ctx.scene
    ? createGhostGuide({
        scene: ctx.scene,
        fetchFn,
        onFrameBound: () => requestRepaint(),
      })
    : null;

  // ── Live Mic Analyser & Room Sonifier ─────────────────────────────────────
  const liveAudio = createLiveAudioAnalyser({
    onError: (msg) => {
      if (liveStatusEl) liveStatusEl.textContent = msg;
    },
  });
  const roomSonifier = createRoomSonifier();

  // ── Build Play Tab Collapsible Sections ───────────────────────────────────
  let morphPad = null;
  let lookBreeder = null;
  let performPanel = null;
  let sculptureControls = null;
  let ghostControls = null;
  let timeSpeedReadout = null;
  let liveStatusEl = null;
  let liveMeterFills = new Map();
  let patchListEl = null;
  let patchParamSelect = null;
  let liveTargetSelect = null;

  const loadPresetsCatalog = async () => {
    if (presetsLoading || !fetchFn) return;
    presetsLoading = true;
    try {
      const res = await fetchFn('/presets');
      if (!res.ok) return;
      const body = await res.json();
      const entries = Array.isArray(body?.presets) ? body.presets : [];
      const docs = await Promise.all(entries.map(async (entry) => {
        try {
          const r = await fetchFn(`/presets/${encodeURIComponent(entry.name)}`);
          if (!r.ok) return null;
          const d = await r.json();
          const values = d?.body?.values ?? d?.values ?? null;
          return values ? { name: entry.name, values } : null;
        } catch {
          return null;
        }
      }));
      presetList = docs.filter(Boolean);
      morphPad?.refresh();
    } catch {
      // Preset server unavailable during offline test boot.
    } finally {
      presetsLoading = false;
    }
  };

  if (playGroup && doc) {
    // 1. Morph Pad (open by default)
    const morphSec = makeSection(doc, 'playMorphSection', 'Morph Pad', true);
    morphPad = createMorphPad({
      container: morphSec.body,
      getPresets: () => presetList,
      getParamSpecs: getParamSpecsObj,
      preview: (values) => { ctx.applyLookValues?.(values, { commit: false }); },
      commit: (values) => { ctx.applyLookValues?.(values, { commit: true }); },
      keyMorph: (values) => {
        ctx.keyLookValues?.(values);
        say('morphed look keyed');
      },
    });

    // 2. Look Breeder
    const breedSec = makeSection(doc, 'playBreederSection', 'Look Breeder', false);
    lookBreeder = createLookBreeder({
      container: breedSec.body,
      getBaseValues: () => ctx.getLookValues?.() ?? {},
      getParamSpecs: getParamSpecsObj,
      preview: (variant) => { ctx.applyLookValues?.(variant, { commit: false }); },
      adopt: (variant) => { ctx.applyLookValues?.(variant, { commit: true }); },
    });

    // 3. Perform
    const perfSec = makeSection(doc, 'playPerformSection', 'Perform', false);
    performPanel = createPerformPanel({
      doc,
      container: perfSec.body,
      gamepad,
      cameraRecorder,
      remote,
      midi,
      telekinesis,
      getParams: getLookParamList,
      onToggleCameraRecord: () => {
        if (cameraRecorder.isRecording()) {
          const keys = cameraRecorder.stop();
          if (keys.length > 0) {
            commitGeneratedCameraKeys(keys);
            say(`${keys.length} camera keys recorded`);
          }
        } else {
          cameraRecorder.start();
          if (editing && !ctx.isPlaying?.()) ctx.togglePlay?.();
        }
      },
      onToggleRemote: () => {
        if (remote.status().running) {
          remote.stop();
        } else {
          if (ctx.freeCamera) remote.setAnchor(ctx.freeCamera);
          remote.start();
        }
      },
      onToggleMidiRecord: () => {
        if (midi.isRecording()) {
          recordedMidiCurves = midi.stopRecording();
          const count = Object.keys(recordedMidiCurves).length;
          say(count ? `${count} MIDI curves recorded` : 'MIDI recording stopped');
        } else {
          midi.startRecording();
          if (editing && !ctx.isPlaying?.()) ctx.togglePlay?.();
        }
      },
      onTelekinesisChange: () => { requestRepaint(); },
    });

    // 4. 4D Time
    const timeSec = makeSection(doc, 'playTimeSection', '4D Time', false);
    if (editing) {
      const remapSub = doc.createElement('div');
      remapSub.className = 'play-sub';
      const remapHead = doc.createElement('div');
      remapHead.className = 'play-subhead';
      const remapTitle = doc.createElement('span');
      remapTitle.textContent = 'Time remap';
      timeSpeedReadout = doc.createElement('span');
      timeSpeedReadout.className = 'play-readout';
      timeSpeedReadout.id = 'playTimeSpeed';
      timeSpeedReadout.textContent = '1.00x';
      remapHead.append(remapTitle, timeSpeedReadout);

      const remapBtns = doc.createElement('div');
      remapBtns.className = 'btnrow';
      const bulletBtn = doc.createElement('button');
      bulletBtn.type = 'button';
      bulletBtn.id = 'playBulletTime';
      bulletBtn.textContent = 'Bullet-time freeze';
      const revBtn = doc.createElement('button');
      revBtn.type = 'button';
      revBtn.id = 'playReverseRamp';
      revBtn.textContent = 'Reverse ramp';
      const resetTimeBtn = doc.createElement('button');
      resetTimeBtn.type = 'button';
      resetTimeBtn.id = 'playResetTime';
      resetTimeBtn.textContent = 'Reset';
      remapBtns.append(bulletBtn, revBtn, resetTimeBtn);
      remapSub.append(remapHead, remapBtns);

      bulletBtn.addEventListener('click', () => {
        const clip = ctx.getSelectedClip?.();
        if (!clip || !Number.isFinite(clip.length) || clip.length <= 0.2) return;
        const duration = clip.length;
        const localNow = Math.max(0, Math.min(duration, (ctx.getProgramSec?.() ?? 0) - clip.start));
        const freezeSec = Math.min(2.0, Math.max(0.25, duration * 0.35));
        const atSec = Math.max(0, Math.min(duration - freezeSec, localNow));
        const rampSec = Math.min(0.5, atSec, Math.max(0, duration - (atSec + freezeSec)));
        const keys = validateTimeRemap(makeBulletTimeFreeze({
          atSec,
          freezeSec,
          rampSec,
          sourceStart: clip.sourceStart ?? 0,
          speed: clip.speed ?? 1,
          duration,
        }));
        ctx.commitClipTimeRemap?.(clip, keys);
        say(`bullet-time freeze at ${atSec.toFixed(2)}s`);
      });

      revBtn.addEventListener('click', () => {
        const clip = ctx.getSelectedClip?.();
        if (!clip || !Number.isFinite(clip.length) || clip.length <= 0.1) return;
        const duration = clip.length;
        const srcStart = clip.sourceStart ?? 0;
        const srcEnd = Math.min(
          clip.source?.duration ?? (srcStart + duration * (clip.speed ?? 1)),
          srcStart + duration * (clip.speed ?? 1),
        );
        if (srcEnd <= srcStart + 1e-3) return;
        const rampSec = Math.min(0.4, duration * 0.25);
        const keys = validateTimeRemap(makeReverseRamp({
          startSec: 0,
          duration,
          sourceStart: srcEnd,
          sourceEnd: srcStart,
          rampSec,
        }));
        ctx.commitClipTimeRemap?.(clip, keys);
        say('reverse ramp applied');
      });

      resetTimeBtn.addEventListener('click', () => {
        const clip = ctx.getSelectedClip?.();
        if (!clip) return;
        ctx.commitClipTimeRemap?.(clip, null);
        say('time remap cleared');
      });

      const sculptSub = doc.createElement('div');
      sculptSub.className = 'play-sub';
      if (timeSculpture) {
        sculptureControls = createTimeSculptureControls({
          container: sculptSub,
          sculpture: timeSculpture,
          doc,
          getCurrentFrame: () => buildSnapshotFrameInput(),
          onRequestRedraw: requestRepaint,
        });
      }
      timeSec.body.append(remapSub, sculptSub);
    } else if (ghostGuide) {
      ghostControls = createGhostGuideControls({
        container: timeSec.body,
        guide: ghostGuide,
        doc,
        onRequestRedraw: requestRepaint,
        getRecordedTakeId: () => lastRecordedTakeId,
        onOpenEditor: (ghostId, recId) => {
          globalThis.location.href = buildEditorPairUrl(ghostId, recId);
        },
      });
      void ghostControls.refreshTakes();
    }

    // 5. Geometry & Audio
    const gaSec = makeSection(doc, 'playGeomAudioSection', 'Geometry & Audio', false);

    // 5a. Scanline Ribbons
    const ribSub = doc.createElement('div');
    ribSub.className = 'play-sub';
    const ribToggleRow = doc.createElement('label');
    ribToggleRow.className = 'check';
    const ribToggle = doc.createElement('input');
    ribToggle.type = 'checkbox';
    ribToggle.id = 'playRibbonsOn';
    ribToggleRow.append(ribToggle, doc.createTextNode(' Scanline ribbons'));

    const ribAxisRow = doc.createElement('div');
    ribAxisRow.className = 'row';
    const ribAxisLabel = doc.createElement('span');
    ribAxisLabel.textContent = 'axis';
    const ribAxis = doc.createElement('select');
    ribAxis.id = 'playRibbonsAxis';
    for (const [val, text] of [['h', 'Horizontal'], ['v', 'Vertical'], ['both', 'Both']]) {
      ribAxis.appendChild(new Option(text, val));
    }
    ribAxis.value = ribbonOpts.axis;
    ribAxisRow.append(ribAxisLabel, ribAxis);

    const ribStrideRow = doc.createElement('div');
    ribStrideRow.className = 'row';
    const ribStrideLabel = doc.createElement('span');
    ribStrideLabel.textContent = 'stride';
    const ribStride = doc.createElement('input');
    ribStride.type = 'range';
    ribStride.min = '2';
    ribStride.max = '24';
    ribStride.step = '1';
    ribStride.value = String(ribbonOpts.stride);
    const ribStrideOut = doc.createElement('output');
    ribStrideOut.value = String(ribbonOpts.stride);
    ribStrideRow.append(ribStrideLabel, ribStride, ribStrideOut);

    const ribColorRow = doc.createElement('div');
    ribColorRow.className = 'row';
    const ribColorLabel = doc.createElement('span');
    ribColorLabel.textContent = 'colour';
    const ribColor = doc.createElement('select');
    for (const mode of RIBBON_COLOR_MODES) ribColor.appendChild(new Option(mode, mode));
    ribColor.value = ribbonOpts.colorMode;
    ribColorRow.append(ribColorLabel, ribColor);

    const ribOpRow = doc.createElement('div');
    ribOpRow.className = 'row';
    const ribOpLabel = doc.createElement('span');
    ribOpLabel.textContent = 'opacity';
    const ribOp = doc.createElement('input');
    ribOp.type = 'range';
    ribOp.min = '0.1';
    ribOp.max = '1';
    ribOp.step = '0.05';
    ribOp.value = String(ribbonOpts.opacity);
    const ribOpOut = doc.createElement('output');
    ribOpOut.value = ribbonOpts.opacity.toFixed(2);
    ribOpRow.append(ribOpLabel, ribOp, ribOpOut);

    ribToggle.addEventListener('change', () => {
      ribbonOpts.enabled = ribToggle.checked;
      if (!ribbonOpts.enabled) ribbonOverlay?.update(null, null, null, { enabled: false });
      requestRepaint();
    });
    ribAxis.addEventListener('change', () => { ribbonOpts.axis = ribAxis.value; requestRepaint(); });
    ribStride.addEventListener('input', () => {
      ribbonOpts.stride = Number(ribStride.value);
      ribStrideOut.value = String(ribbonOpts.stride);
      requestRepaint();
    });
    ribColor.addEventListener('change', () => { ribbonOpts.colorMode = ribColor.value; requestRepaint(); });
    ribOp.addEventListener('input', () => {
      ribbonOpts.opacity = Number(ribOp.value);
      ribOpOut.value = ribbonOpts.opacity.toFixed(2);
      requestRepaint();
    });
    ribSub.append(ribToggleRow, ribAxisRow, ribStrideRow, ribColorRow, ribOpRow);

    // 5b. Kinetic Particles
    const partSub = doc.createElement('div');
    partSub.className = 'play-sub';
    const partToggleRow = doc.createElement('label');
    partToggleRow.className = 'check';
    const partToggle = doc.createElement('input');
    partToggle.type = 'checkbox';
    partToggle.id = 'playParticlesOn';
    partToggleRow.append(partToggle, doc.createTextNode(' Kinetic particles'));

    const partThrRow = doc.createElement('div');
    partThrRow.className = 'row';
    const partThrLabel = doc.createElement('span');
    partThrLabel.textContent = 'threshold';
    const partThr = doc.createElement('input');
    partThr.type = 'range';
    partThr.min = '10';
    partThr.max = '240';
    partThr.step = '5';
    partThr.value = String(particleOpts.threshold);
    const partThrOut = doc.createElement('output');
    partThrOut.value = `${particleOpts.threshold}`;
    partThrRow.append(partThrLabel, partThr, partThrOut);

    const partCurlRow = doc.createElement('div');
    partCurlRow.className = 'row';
    const partCurlLabel = doc.createElement('span');
    partCurlLabel.textContent = 'curl';
    const partCurl = doc.createElement('input');
    partCurl.type = 'range';
    partCurl.min = '0';
    partCurl.max = '2.5';
    partCurl.step = '0.05';
    partCurl.value = String(particleOpts.curl);
    const partCurlOut = doc.createElement('output');
    partCurlOut.value = particleOpts.curl.toFixed(2);
    partCurlRow.append(partCurlLabel, partCurl, partCurlOut);

    const partGravRow = doc.createElement('div');
    partGravRow.className = 'row';
    const partGravLabel = doc.createElement('span');
    partGravLabel.textContent = 'gravity';
    const partGrav = doc.createElement('input');
    partGrav.type = 'range';
    partGrav.min = '-2';
    partGrav.max = '4';
    partGrav.step = '0.1';
    partGrav.value = String(particleOpts.gravity);
    const partGravOut = doc.createElement('output');
    partGravOut.value = particleOpts.gravity.toFixed(1);
    partGravRow.append(partGravLabel, partGrav, partGravOut);

    const partBtnRow = doc.createElement('div');
    partBtnRow.className = 'btnrow';
    const partClearBtn = doc.createElement('button');
    partClearBtn.type = 'button';
    partClearBtn.textContent = 'Clear particles';
    partBtnRow.append(partClearBtn);

    partToggle.addEventListener('change', () => {
      particleOpts.enabled = partToggle.checked;
      if (!particleOpts.enabled) kineticParticles?.clear();
      requestRepaint();
    });
    partThr.addEventListener('input', () => {
      particleOpts.threshold = Number(partThr.value);
      partThrOut.value = String(particleOpts.threshold);
    });
    partCurl.addEventListener('input', () => {
      particleOpts.curl = Number(partCurl.value);
      partCurlOut.value = particleOpts.curl.toFixed(2);
    });
    partGrav.addEventListener('input', () => {
      particleOpts.gravity = Number(partGrav.value);
      partGravOut.value = particleOpts.gravity.toFixed(1);
    });
    partClearBtn.addEventListener('click', () => {
      kineticParticles?.clear();
      requestRepaint();
    });
    partSub.append(partToggleRow, partThrRow, partCurlRow, partGravRow, partBtnRow);

    // 5c. Live Mic VJ
    const micSub = doc.createElement('div');
    micSub.className = 'play-sub';
    const micHead = doc.createElement('div');
    micHead.className = 'play-subhead';
    const micTitle = doc.createElement('span');
    micTitle.textContent = 'Live mic VJ';
    liveStatusEl = doc.createElement('span');
    liveStatusEl.className = 'play-readout';
    liveStatusEl.textContent = 'Off';
    micHead.append(micTitle, liveStatusEl);

    const micBtnRow = doc.createElement('div');
    micBtnRow.className = 'btnrow';
    const micBtn = doc.createElement('button');
    micBtn.type = 'button';
    micBtn.id = 'playMicToggle';
    micBtn.setAttribute('aria-pressed', 'false');
    micBtn.textContent = 'Live mic';
    micBtnRow.append(micBtn);

    const metersWrap = doc.createElement('div');
    metersWrap.className = 'play-meters';
    liveMeterFills = new Map();
    for (const band of AUDIO_BAND_NAMES) {
      const col = doc.createElement('div');
      col.className = 'play-meter';
      const bar = doc.createElement('div');
      bar.className = 'play-meter-bar';
      const fill = doc.createElement('i');
      bar.appendChild(fill);
      const lbl = doc.createElement('span');
      lbl.textContent = band;
      col.append(bar, lbl);
      metersWrap.appendChild(col);
      liveMeterFills.set(band, fill);
    }

    const micRouteRow = doc.createElement('div');
    micRouteRow.className = 'row';
    const micBandSel = doc.createElement('select');
    micBandSel.setAttribute('aria-label', 'Live audio band');
    for (const band of AUDIO_BAND_NAMES) micBandSel.appendChild(new Option(band, band));
    liveTargetSelect = doc.createElement('select');
    liveTargetSelect.setAttribute('aria-label', 'Live audio target');
    const micDepth = doc.createElement('input');
    micDepth.type = 'range';
    micDepth.min = '-1';
    micDepth.max = '1';
    micDepth.step = '0.05';
    micDepth.value = '0.35';
    micDepth.setAttribute('aria-label', 'Live modulation depth');
    micRouteRow.append(micBandSel, liveTargetSelect);

    const micDepthRow = doc.createElement('div');
    micDepthRow.className = 'row';
    const micDepthLbl = doc.createElement('span');
    micDepthLbl.textContent = 'depth';
    const micDepthOut = doc.createElement('output');
    micDepthOut.value = '0.35';
    micDepthRow.append(micDepthLbl, micDepth, micDepthOut);

    const syncLiveMapping = () => {
      const target = liveTargetSelect.value;
      const depth = Number(micDepth.value);
      micDepthOut.value = depth.toFixed(2);
      if (!target || Math.abs(depth) < 1e-4) {
        liveMappings = [];
        return;
      }
      try {
        liveMappings = checkMappings([{
          band: micBandSel.value,
          clip: null,
          param: target,
          depth,
          curve: 'linear',
          threshold: 0.05,
        }]);
      } catch {
        liveMappings = [];
      }
    };
    micBandSel.addEventListener('change', syncLiveMapping);
    liveTargetSelect.addEventListener('change', syncLiveMapping);
    micDepth.addEventListener('input', syncLiveMapping);

    micBtn.addEventListener('click', async () => {
      if (liveAudio.status().running) {
        liveAudio.stop();
        micBtn.setAttribute('aria-pressed', 'false');
        liveStatusEl.textContent = 'Off';
        resetModulatedParams();
      } else {
        liveStatusEl.textContent = 'Starting…';
        const res = await liveAudio.start();
        micBtn.setAttribute('aria-pressed', String(res.ok));
        liveStatusEl.textContent = res.ok ? (res.deviceLabel || 'Live') : (res.error || 'Unavailable');
      }
    });
    micSub.append(micHead, micBtnRow, metersWrap, micRouteRow, micDepthRow);

    // 5d. Multi-Band Patchbay (for imported project audio)
    const patchSub = doc.createElement('div');
    patchSub.className = 'play-sub';
    const patchHead = doc.createElement('div');
    patchHead.className = 'play-subhead';
    const patchTitle = doc.createElement('span');
    patchTitle.textContent = 'Multi-band patchbay';
    patchHead.append(patchTitle);

    const patchRow = doc.createElement('div');
    patchRow.className = 'row';
    const patchBandSel = doc.createElement('select');
    patchBandSel.setAttribute('aria-label', 'Patchbay band');
    for (const b of AUDIO_BAND_NAMES) patchBandSel.appendChild(new Option(b, b));
    const patchCurveSel = doc.createElement('select');
    patchCurveSel.setAttribute('aria-label', 'Patchbay curve');
    for (const c of MAPPING_CURVES) patchCurveSel.appendChild(new Option(c, c));
    patchRow.append(patchBandSel, patchCurveSel);

    const patchTargetRow = doc.createElement('div');
    patchTargetRow.className = 'row';
    patchParamSelect = doc.createElement('select');
    patchParamSelect.setAttribute('aria-label', 'Patchbay parameter');
    const patchAddBtn = doc.createElement('button');
    patchAddBtn.type = 'button';
    patchAddBtn.textContent = '+ Route';
    patchTargetRow.append(patchParamSelect, patchAddBtn);

    patchListEl = doc.createElement('ul');
    patchListEl.className = 'play-patch-list';

    const paintPatchList = () => {
      patchListEl.replaceChildren();
      trackMappings.forEach((m, idx) => {
        const li = doc.createElement('li');
        li.className = 'play-patch-item';
        const label = doc.createElement('span');
        label.textContent = `${m.band} (${m.curve}) -> ${m.param}`;
        const rm = doc.createElement('button');
        rm.type = 'button';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => {
          trackMappings = trackMappings.filter((_, i) => i !== idx);
          resetModulatedParams();
          paintPatchList();
          requestRepaint();
        });
        li.append(label, rm);
        patchListEl.appendChild(li);
      });
    };

    patchAddBtn.addEventListener('click', () => {
      const param = patchParamSelect.value;
      if (!param) return;
      const spec = getParamSpecsObj()[param];
      const span = spec && Number.isFinite(spec.max - spec.min) ? (spec.max - spec.min) * 0.35 : 0.35;
      const clipId = spec?.scope === 'clip' ? (ctx.getSelectedClip?.()?.id ?? null) : null;
      try {
        trackMappings = checkMappings([
          ...trackMappings,
          { band: patchBandSel.value, clip: clipId, param, depth: span, curve: patchCurveSel.value, threshold: 0.05 },
        ]);
        void refreshAudioBands();
        paintPatchList();
        requestRepaint();
      } catch (err) {
        say(err.message);
      }
    });
    patchSub.append(patchHead, patchRow, patchTargetRow, patchListEl);

    // 5e. Room Sonifier
    const sonSub = doc.createElement('div');
    sonSub.className = 'play-sub';
    const sonBtnRow = doc.createElement('div');
    sonBtnRow.className = 'btnrow';
    const sonBtn = doc.createElement('button');
    sonBtn.type = 'button';
    sonBtn.id = 'playSonifyToggle';
    sonBtn.setAttribute('aria-pressed', 'false');
    sonBtn.textContent = 'Sonify room';
    sonBtnRow.append(sonBtn);

    const sonScaleRow = doc.createElement('div');
    sonScaleRow.className = 'row';
    const sonScaleLbl = doc.createElement('span');
    sonScaleLbl.textContent = 'scale';
    const sonScaleSel = doc.createElement('select');
    for (const s of SONIFY_SCALES) sonScaleSel.appendChild(new Option(s, s));
    sonScaleRow.append(sonScaleLbl, sonScaleSel);

    const sonVolRow = doc.createElement('div');
    sonVolRow.className = 'row';
    const sonVolLbl = doc.createElement('span');
    sonVolLbl.textContent = 'volume';
    const sonVol = doc.createElement('input');
    sonVol.type = 'range';
    sonVol.min = '0';
    sonVol.max = '1';
    sonVol.step = '0.02';
    sonVol.value = '0.35';
    const sonVolOut = doc.createElement('output');
    sonVolOut.value = '0.35';
    sonVolRow.append(sonVolLbl, sonVol, sonVolOut);

    sonBtn.addEventListener('click', async () => {
      if (sonifyEnabled) {
        sonifyEnabled = false;
        roomSonifier.stop();
        sonBtn.setAttribute('aria-pressed', 'false');
      } else {
        const res = await roomSonifier.start();
        sonifyEnabled = res.ok;
        sonBtn.setAttribute('aria-pressed', String(res.ok));
        if (!res.ok && res.error) say(res.error);
      }
    });
    sonScaleSel.addEventListener('change', () => {
      roomSonifier.setOptions({ scale: sonScaleSel.value });
    });
    sonVol.addEventListener('input', () => {
      const v = Number(sonVol.value);
      sonVolOut.value = v.toFixed(2);
      roomSonifier.setOptions({ volume: v });
    });
    sonSub.append(sonBtnRow, sonScaleRow, sonVolRow);

    // 5f. Stereo IPD & Convergence quick controls
    const stSub = doc.createElement('div');
    stSub.className = 'play-sub';
    const stHead = doc.createElement('div');
    stHead.className = 'play-subhead';
    const stTitle = doc.createElement('span');
    stTitle.textContent = 'Stereo 3D';
    stHead.append(stTitle);

    const stModeRow = doc.createElement('div');
    stModeRow.className = 'row';
    const stModeLbl = doc.createElement('span');
    stModeLbl.textContent = 'mode';
    const stModeSel = doc.createElement('select');
    stModeSel.id = 'playStereoMode';
    for (const m of STEREO_MODES) stModeSel.appendChild(new Option(STEREO_LABELS[m] ?? m, m));
    stModeRow.append(stModeLbl, stModeSel);

    const stIpdRow = doc.createElement('div');
    stIpdRow.className = 'row';
    const stIpdLbl = doc.createElement('span');
    stIpdLbl.textContent = 'IPD (mm)';
    const stIpd = doc.createElement('input');
    stIpd.id = 'playStereoIpd';
    stIpd.type = 'range';
    stIpd.min = '0';
    stIpd.max = '120';
    stIpd.step = '1';
    stIpd.value = String(Math.round(STEREO_DEFAULTS.ipd * 1000));
    const stIpdOut = doc.createElement('output');
    stIpdOut.value = `${stIpd.value}mm`;
    stIpdRow.append(stIpdLbl, stIpd, stIpdOut);

    const stConvRow = doc.createElement('div');
    stConvRow.className = 'row';
    const stConvLbl = doc.createElement('span');
    stConvLbl.textContent = 'focus (m)';
    const stConv = doc.createElement('input');
    stConv.id = 'playStereoFocus';
    stConv.type = 'range';
    stConv.min = '0.5';
    stConv.max = '6';
    stConv.step = '0.1';
    stConv.value = String(STEREO_DEFAULTS.convergence);
    const stConvOut = doc.createElement('output');
    stConvOut.value = `${STEREO_DEFAULTS.convergence.toFixed(1)}m`;
    stConvRow.append(stConvLbl, stConv, stConvOut);

    stModeSel.addEventListener('change', () => {
      if (!stereoView) return;
      stereoView.setMode(stModeSel.value);
      paintStereoMenu();
      requestRepaint();
    });
    stIpd.addEventListener('input', () => {
      const mm = Number(stIpd.value);
      stIpdOut.value = `${mm}mm`;
      stereoView?.setIpd(mm / 1000);
      requestRepaint();
    });
    stConv.addEventListener('input', () => {
      const m = Number(stConv.value);
      stConvOut.value = `${m.toFixed(1)}m`;
      stereoView?.setConvergence(m);
      requestRepaint();
    });
    if (menuStereo && stereoView) {
      menuStereo.addEventListener('click', () => {
        stModeSel.value = stereoView.getMode();
      });
    }
    stSub.append(stHead, stModeRow, stIpdRow, stConvRow);

    gaSec.body.append(ribSub, partSub, micSub, patchSub, sonSub, stSub);
    playGroup.append(morphSec.details, breedSec.details, perfSec.details, timeSec.details, gaSec.details);
  }

  const syncEffectParamSelects = () => {
    const list = getEffectParamList();
    for (const sel of [liveTargetSelect, patchParamSelect]) {
      if (!sel) continue;
      const prev = sel.value;
      sel.replaceChildren(
        new Option('None', ''),
        ...list.map((p) => new Option(p.id, p.id)),
      );
      if (prev && list.some((p) => p.id === prev)) sel.value = prev;
    }
  };
  syncEffectParamSelects();

  // ── Frame Snapshot Helper (Statues & Spatial Exports) ─────────────────────
  function buildSnapshotFrameInput() {
    const snap = ctx.getCurrentFrameData?.();
    if (!snap || !snap.depth) return null;
    const rgba = extractColorRgba(snap.colorImage, DEPTH_W, DEPTH_H, rgbaScratch);
    return {
      depth: snap.depth,
      rgba,
      colorImage: snap.colorImage ?? null,
      width: DEPTH_W,
      height: DEPTH_H,
      intrinsics: snap.intrinsics,
      crop: buildSpatialCrop(snap.framing),
      tilt: snap.tilt ?? 0,
      roll: snap.roll ?? 0,
      levelQuaternion: snap.levelQuaternion ?? null,
      displacement: snap.displacement ?? null,
    };
  }

  // ── Spatial Exports (.html Postcard, .ply, .glb) ──────────────────────────
  const exportSpatialMesh = (format) => {
    try {
      const frame = buildSnapshotFrameInput();
      if (!frame || !frame.depth) {
        say('no active depth frame to export');
        return;
      }
      const points = extractSculptedPoints(frame);
      if (points.count === 0) {
        say('no visible points in current frame to export');
        return;
      }
      const rawName = doc?.getElementById('tExportName')?.value ?? '';
      const takeId = ctx.getSelectedClip?.()?.take?.id ?? 'braindance';
      const filename = resolveSpatialExportName(rawName, takeId, format);
      const bytes = format === 'ply'
        ? encodePly(points)
        : encodeGlb(points, { name: filename.replace(/\.glb$/, '') });
      const mime = format === 'ply' ? 'application/octet-stream' : 'model/gltf-binary';
      triggerDownload(doc, new Blob([bytes], { type: mime }), filename);
      say(`exported ${filename} (${points.count} points)`);
    } catch (err) {
      say(err.message);
    }
  };

  const exportPostcard = () => {
    try {
      const snap = ctx.getCurrentFrameData?.();
      if (!snap || !snap.depth) {
        say('no active depth frame to export');
        return;
      }
      const cached = ctx.getPostcardFrames?.(24) ?? [];
      const frames = cached.length > 0
        ? cached.map((f, i) => ({
            t: f.t ?? i / 15,
            depth: f.depth,
            rgba: f.bitmap ? extractColorRgba(f.bitmap, DEPTH_W, DEPTH_H, rgbaScratch) : null,
          }))
        : [{
            t: 0,
            depth: new Uint16Array(snap.depth),
            rgba: extractColorRgba(snap.colorImage, DEPTH_W, DEPTH_H, rgbaScratch),
          }];
      const rawName = doc?.getElementById('tExportName')?.value ?? '';
      const takeId = ctx.getSelectedClip?.()?.take?.id ?? 'braindance';
      const filename = resolveSpatialExportName(rawName, takeId, 'html');
      const html = buildPostcardHtml({
        title: filename.replace(/\.html$/, ''),
        frames,
        intrinsics: { width: DEPTH_W, height: DEPTH_H, ...snap.intrinsics },
        cameraKeys: ctx.getCameraKeys?.() ?? [],
        look: {
          pointSize: snap.pointSize ?? 6.5,
          nearClip: snap.framing?.nearClip ?? FRAMING_DEFAULTS.near,
          farClip: snap.framing?.farClip ?? FRAMING_DEFAULTS.far,
        },
      });
      triggerDownload(doc, new Blob([html], { type: 'text/html;charset=utf-8' }), filename);
      say(`exported ${filename} (${frames.length} frames)`);
    } catch (err) {
      say(err.message);
    }
  };

  btnPostcard?.addEventListener('click', exportPostcard);
  btnPly?.addEventListener('click', () => exportSpatialMesh('ply'));
  btnGlb?.addEventListener('click', () => exportSpatialMesh('glb'));

  // ── Modulation Helpers ────────────────────────────────────────────────────
  function resetModulatedParams() {
    for (const param of activeModulatedParams) {
      ctx.restoreParam?.(param);
    }
    activeModulatedParams.clear();
  }

  function applyEvaluatedDeltas(deltas) {
    const nextTouched = new Set();
    for (const item of deltas) {
      const base = ctx.getParam?.(item.param);
      if (typeof base !== 'number' || !Number.isFinite(base)) continue;
      ctx.applyParamOverride?.(item.param, base + item.delta, item.clip);
      nextTouched.add(item.param);
    }
    for (const prev of activeModulatedParams) {
      if (!nextTouched.has(prev)) ctx.restoreParam?.(prev);
    }
    activeModulatedParams = nextTouched;
  }

  // ── Per-Frame Lifecycle Hooks ─────────────────────────────────────────────
  function stepNavigation(dtSec) {
    const cam = ctx.freeCamera;
    const target = ctx.getControls?.()?.target ?? null;
    if (!cam) return false;
    let moved = false;
    const gp = gamepad.step(cam, target, ctx.worldUp, dtSec);
    if (gp.moved) moved = true;
    if (gp.actions.togglePlay) ctx.togglePlay?.();
    if (gp.actions.mark) ctx.triggerMark?.();
    if (gp.actions.toggleRecord) ctx.toggleRecord?.();
    if (remote.status().running && remote.apply(cam, target, dtSec)) moved = true;
    return moved;
  }

  function beforeFrame(t, { exporting = false, programOut = false } = {}) {
    if (ghostGuide) ghostGuide.setProgramOutputActive(exporting || programOut);

    // Replay recorded MIDI curves during edit playback.
    const curveEntries = Object.entries(recordedMidiCurves);
    if (editing && curveEntries.length > 0 && !midi.isRecording()) {
      for (const [paramId, curve] of curveEntries) {
        const spec = getParamSpecsObj()[paramId];
        if (!spec || spec.kind !== 'scalar') continue;
        const norm = midiCurveAt(curve, t);
        const val = spec.min + norm * (spec.max - spec.min);
        ctx.applyParamOverride?.(paramId, val, null);
      }
    }

    // Apply multi-band patchbay or live mic mappings.
    const deltas = [];
    if (liveAudio.status().running && liveMappings.length > 0) {
      const levels = liveAudio.read(performance.now());
      paintLiveMeters(levels);
      for (const d of evaluateMappings(levels, 0, liveMappings)) deltas.push(d);
    }
    if (editing && trackMappings.length > 0 && multiBand) {
      const clip = ctx.getAudioClip?.();
      const sec = Math.max(0, t - (clip?.start ?? 0));
      const levels = bandLevelsAt(multiBand, sec);
      if (!liveAudio.status().running) paintLiveMeters(levels);
      for (const d of evaluateMappings(multiBand, sec, trackMappings)) deltas.push(d);
    }
    if (deltas.length > 0) applyEvaluatedDeltas(deltas);
    else if (activeModulatedParams.size > 0) resetModulatedParams();

    // Update 4D Time speed readout on edit surface.
    if (editing && timeSpeedReadout) {
      const clip = ctx.getSelectedClip?.();
      if (clip) {
        const speed = timeRemapSpeedAt(clip, t - clip.start);
        timeSpeedReadout.textContent = `${speed.toFixed(2)}x`;
      }
    }
  }

  function paintLiveMeters(levels) {
    if (!levels) return;
    for (const band of AUDIO_BAND_NAMES) {
      const fill = liveMeterFills.get(band);
      if (fill) fill.style.height = `${Math.round(Math.max(0, Math.min(1, levels[band] ?? 0)) * 100)}%`;
    }
  }

  function afterClipStep(t, { exporting = false, programOut = false } = {}) {
    const snap = ctx.getCurrentFrameData?.();
    if (!snap) return;

    // Record live camera pass if armed.
    if (cameraRecorder.isRecording() && ctx.freeCamera) {
      cameraRecorder.sample(t, ctx.freeCamera);
    }

    // Sync ghost guide viewport uniforms on /record.
    if (ghostGuide && !exporting && !programOut) {
      ghostGuide.setViewport({
        bufferHeight: snap.bufferHeight,
        pointCeiling: snap.pointCeiling,
        lensReference: snap.lensReference,
        pointSize: snap.pointSize,
      });
      ghostGuide.setLevelling(snap.tilt ?? 0, snap.roll ?? 0);
      ghostGuide.setCrop(buildSpatialCrop(snap.framing));
    }

    // Depth telekinesis tracking.
    if (telekinesis.isEnabled() && snap.depth) {
      const res = telekinesis.update(
        snap.depth,
        DEPTH_W,
        DEPTH_H,
        snap.intrinsics,
        buildSpatialCrop(snap.framing),
        snap.dtSec ?? 1 / 30,
      );
      if (res.found && res.params) {
        ctx.setParam?.('regionX', res.params.regionX, { commit: false });
        ctx.setParam?.('regionY', res.params.regionY, { commit: false });
        ctx.setParam?.('regionZ', res.params.regionZ, { commit: false });
        if (res.params.regionSoft !== undefined) {
          ctx.setParam?.('regionSoft', res.params.regionSoft, { commit: false });
        }
        if (res.params.latticeCell !== undefined) {
          ctx.setParam?.('cell', res.params.latticeCell, { commit: false });
        }
      }
    }

    // Scanline ribbons overlay.
    if (ribbonOverlay) {
      if (ribbonOpts.enabled && snap.depth) {
        ribbonOverlay.setTransform(snap.levelQuaternion, snap.position, snap.rotation);
        ribbonOverlay.update(snap.depth, snap.colorImage, snap.intrinsics, {
          ...ribbonOpts,
          nearClip: snap.framing?.nearClip ?? ribbonOpts.nearClip,
          farClip: snap.framing?.farClip ?? ribbonOpts.farClip,
        });
      } else {
        ribbonOverlay.update(null, null, null, { enabled: false });
      }
    }

    // Kinetic particles simulation.
    if (kineticParticles) {
      if (particleOpts.enabled && snap.depth) {
        kineticParticles.step(snap.dtSec ?? 1 / 30, snap.depthPrev ?? snap.depth, snap.depth, snap.intrinsics, {
          ...particleOpts,
          nearClip: snap.framing?.nearClip ?? particleOpts.nearClip,
          farClip: snap.framing?.farClip ?? particleOpts.farClip,
          levelQuat: snap.levelQuaternion,
        });
      } else {
        kineticParticles.step(0, null, null, null, { enabled: false });
      }
    }

    // Volumetric slit-scan ring + statues viewport sync.
    if (timeSculpture) {
      timeSculpture.setViewport({
        bufferHeight: snap.bufferHeight,
        pointCeiling: snap.pointCeiling,
        lensReference: snap.lensReference,
        pointSize: snap.pointSize,
      });
      if (snap.regionCentre) {
        timeSculpture.setRegionCentre(snap.regionCentre[0], snap.regionCentre[1], snap.regionCentre[2]);
      }
      const ss = timeSculpture.getState().slitScan;
      if (ss.enabled && snap.depth && snap.depth !== lastDepthRef) {
        lastDepthRef = snap.depth;
        timeSculpture.pushSlitScanFrame({
          depth: snap.depth,
          colorImage: snap.colorImage,
          intrinsics: snap.intrinsics,
          tilt: snap.tilt ?? 0,
          roll: snap.roll ?? 0,
          crop: buildSpatialCrop(snap.framing),
        });
        sculptureControls?.sync();
      }
    }

    // Room sonification.
    if (sonifyEnabled && snap.depth) {
      const features = computeDepthAudioFeatures(
        snap.depth,
        DEPTH_W,
        DEPTH_H,
        snap.intrinsics,
        snap.regionBox ?? null,
        prevSonifyDepth,
      );
      roomSonifier.update(features);
      if (!prevSonifyDepth || prevSonifyDepth.length !== snap.depth.length) {
        prevSonifyDepth = new Uint16Array(snap.depth.length);
      }
      prevSonifyDepth.set(snap.depth);
    }
  }

  function afterFrame() {
    if (ghostGuide) ghostGuide.setProgramOutputActive(false);
  }

  function renderStereoIfActive(camera) {
    if (!stereoView || stereoView.getMode() === 'off') return false;
    stereoView.render(camera);
    return true;
  }

  function tick() {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - lastTickMs) / 1000));
    lastTickMs = now;

    if (stepNavigation(dt)) requestRepaint();
    if (ghostGuide) {
      const res = ghostGuide.update(now / 1000);
      if (res.dirty) requestRepaint();
    }
    if (liveAudio.status().running) {
      const levels = liveAudio.read(now);
      paintLiveMeters(levels);
      if (liveMappings.length > 0) requestRepaint();
    }
    if (particleOpts.enabled && kineticParticles && kineticParticles.getCount() > 0) {
      requestRepaint();
    }
    performPanel?.paint();
  }

  function onRecordState(state) {
    if (!state || !ghostGuide) return;
    const rec = Boolean(state.recording);
    if (rec && !wasRecording) {
      if (state.takeId) lastRecordedTakeId = state.takeId;
      ghostGuide.onRecordStart(performance.now() / 1000);
    } else if (!rec && wasRecording) {
      ghostGuide.onRecordStop(lastRecordedTakeId);
      ghostControls?.sync();
    }
    if (rec && state.takeId) lastRecordedTakeId = state.takeId;
    wasRecording = rec;
  }

  void loadPresetsCatalog();
  if (editing) void refreshAudioBands();

  return {
    stepNavigation,
    beforeFrame,
    afterClipStep,
    afterFrame,
    renderStereoIfActive,
    tick,
    onRecordState,
    onTabActivated: () => {
      performPanel?.paint();
      sculptureControls?.sync();
      ghostControls?.sync();
      if (presetList.length === 0) void loadPresetsCatalog();
      if (editing) void refreshAudioBands();
    },
    onPresetsChanged: () => { void loadPresetsCatalog(); },
    onAudioChanged: () => { void refreshAudioBands(); },
    onEffectsChanged: () => {
      syncEffectParamSelects();
      morphPad?.refresh();
      performPanel?.paint();
    },
    getState: () => ({
      presetsLoaded: presetList.length,
      stereo: stereoView?.getState() ?? null,
      ribbons: { ...ribbonOpts, segments: ribbonOverlay?.getSegmentCount() ?? 0 },
      particles: { ...particleOpts, count: kineticParticles?.getCount() ?? 0 },
      sculpture: timeSculpture?.getState() ?? null,
      ghost: ghostGuide?.getState() ?? null,
      liveAudio: liveAudio.status(),
      sonifier: roomSonifier.status(),
      gamepad: gamepad.status(),
      remote: remote.status(),
      midi: midi.status(),
      telekinesis: telekinesis.lastState(),
      trackMappings: trackMappings.length,
      multiBandOnsets: multiBandOnsets.length,
    }),
    openEffectLab: () => effectLab?.open(),
    setStereoMode: (mode) => {
      if (!stereoView) return;
      stereoView.setMode(mode);
      paintStereoMenu();
      requestRepaint();
    },
    destroy: () => {
      morphPad?.destroy();
      lookBreeder?.destroy();
      choreoControls?.destroy();
      performPanel?.destroy();
      sculptureControls?.dispose();
      ghostControls?.dispose();
      ribbonOverlay?.dispose();
      kineticParticles?.dispose();
      timeSculpture?.dispose();
      ghostGuide?.dispose();
      effectLab?.destroy();
      liveAudio.stop();
      roomSonifier.stop({ immediate: true });
      remote.stop();
      midi.disconnect();
    },
  };
}
