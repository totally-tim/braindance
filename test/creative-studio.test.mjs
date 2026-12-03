import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildSpatialCrop,
  createCreativeStudio,
  extractColorRgba,
  mergeCameraKeys,
  resolveSpatialExportName,
} from '../web/creative-studio.js';

test('mergeCameraKeys replaces keys inside generated range and aligns quaternion hemispheres', () => {
  const existing = [
    { t: 0, value: { position: [0, 0, 1], quaternion: [0, 0, 0, 1], fov: 50 } },
    { t: 2, value: { position: [0, 0, 2], quaternion: [0, 0, 0, 1], fov: 50 } },
    { t: 10, value: { position: [1, 0, 1], quaternion: [0, 0, 0, -1], fov: 50 } },
  ];
  const generated = [
    { t: 1.5, value: { position: [0, 1, 1], quaternion: [0, 0, 0, -1], fov: 45 } },
    { t: 3.5, value: { position: [0, 1, 2], quaternion: [0, 0, 0, 1], fov: 40 } },
  ];
  const merged = mergeCameraKeys(existing, generated);
  assert.deepEqual(merged.map((k) => k.t), [0, 1.5, 3.5, 10]);
  // Every consecutive pair stays in the positive dot-product hemisphere.
  for (let i = 1; i < merged.length; i++) {
    const a = merged[i - 1].value.quaternion;
    const b = merged[i].value.quaternion;
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    assert.ok(dot >= 0, `expected hemisphere alignment at index ${i}, got dot=${dot}`);
  }
});

test('resolveSpatialExportName sanitizes names and appends requested extension once', () => {
  assert.equal(resolveSpatialExportName('my shot.mp4', 'take1', 'ply'), 'my-shot.ply');
  assert.equal(resolveSpatialExportName('scene.glb', 'take1', 'glb'), 'scene.glb');
  assert.equal(resolveSpatialExportName('', '2026-take2', 'html'), '2026-take2.html');
  assert.equal(resolveSpatialExportName('   ', '', '.ply'), 'braindance.ply');
});

test('buildSpatialCrop normalizes registry framing params with safe defaults', () => {
  const crop = buildSpatialCrop({ crop: false, nearClip: 0.5, farClip: 3.2, cropL: -1.5, cropR: 1.5, cropB: -1, cropT: 2 });
  assert.deepEqual(crop, {
    crop: false,
    near: 0.5,
    far: 3.2,
    left: -1.5,
    right: 1.5,
    bottom: -1,
    top: 2,
  });
  const defaults = buildSpatialCrop({});
  assert.equal(defaults.crop, true);
  assert.ok(defaults.far > defaults.near);
});

test('extractColorRgba accepts typed arrays directly and returns null on missing image', () => {
  assert.equal(extractColorRgba(null, 4, 4), null);
  const raw = new Uint8ClampedArray(4 * 4 * 4).fill(128);
  const out = extractColorRgba(raw, 4, 4);
  assert.ok(out instanceof Uint8Array);
  assert.equal(out.length, 64);
  assert.equal(out[0], 128);
});

test('createCreativeStudio leaves stereo off by default and bypasses stereo render in off mode', () => {
  let rendered = 0;
  const fakeRenderer = {
    render() { rendered++; },
    getSize(out) { out.set(640, 480); return out; },
    getRenderTarget() { return null; },
    setRenderTarget() {},
  };
  const fakeScene = { add() {}, remove() {} };
  const studio = createCreativeStudio({
    document: null,
    editing: true,
    renderer: fakeRenderer,
    scene: fakeScene,
    fetch: async () => ({ ok: false, json: async () => ({}) }),
  });

  assert.equal(studio.getState().stereo.mode, 'off');
  assert.equal(studio.renderStereoIfActive({}), false);
  assert.equal(rendered, 0);

  studio.setStereoMode('anaglyph');
  assert.equal(studio.getState().stereo.mode, 'anaglyph');
  studio.setStereoMode('off');
  assert.equal(studio.renderStereoIfActive({}), false);
  studio.destroy();
});

test('web/index.html declares Play tab, Choreography mount, View menu items, and spatial exports cleanly', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const id of [
    'panelTabPlay',
    'playGroup',
    'cameraChoreoGroup',
    'cameraChoreoMount',
    'menuEffectLab',
    'menuStereo',
    'tExportPostcard',
    'tExportPly',
    'tExportGlb',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `expected #${id} in web/index.html`);
  }
  assert.doesNotMatch(html, /body\.editing #panelTabPlay|body:not\(\.editing\) #panelTabPlay/);
});
