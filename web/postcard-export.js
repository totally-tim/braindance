// Self-contained interactive Braindance Postcard HTML generator: zero external dependencies,
// inline WebGL2 point-cloud renderer, authored camera rail, interactive orbit, gyro parallax,
// and WebXR immersive-vr support.

import { DEPTH_H, DEPTH_W } from './format.js';
import { FRAMING_DEFAULTS } from './crop-box.js';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes) {
  const len = bytes.length;
  let out = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += BASE64_CHARS[(n >>> 18) & 63]
      + BASE64_CHARS[(n >>> 12) & 63]
      + BASE64_CHARS[(n >>> 6) & 63]
      + BASE64_CHARS[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i];
    out += `${BASE64_CHARS[(n >>> 2) & 63]}${BASE64_CHARS[(n << 4) & 63]}==`;
  } else if (rem === 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    out += `${BASE64_CHARS[(n >>> 10) & 63]}${BASE64_CHARS[(n >>> 4) & 63]}${BASE64_CHARS[(n << 2) & 63]}=`;
  }
  return out;
}

/**
 * Lossless zero-run RLE encoder for u16 depth grids: a `0` token is followed by a u16 run count
 * (1..65535); every non-zero millimetre reading is written directly as little-endian u16.
 */
export function encodeDepthRle(depth) {
  if (!(depth instanceof Uint16Array)) {
    throw new TypeError('encodeDepthRle requires a Uint16Array');
  }
  const words = [];
  let i = 0;
  const n = depth.length;
  while (i < n) {
    const v = depth[i];
    if (v === 0) {
      let run = 1;
      while (i + run < n && depth[i + run] === 0 && run < 0xffff) run++;
      words.push(0, run);
      i += run;
    } else {
      words.push(v);
      i++;
    }
  }
  const out = new Uint8Array(words.length * 2);
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    out[k * 2] = w & 0xff;
    out[k * 2 + 1] = (w >>> 8) & 0xff;
  }
  return out;
}

/** Inverse of `encodeDepthRle`, decoding back into a `Uint16Array` of `pixelCount` samples. */
export function decodeDepthRle(bytes, pixelCount) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('decodeDepthRle requires a Uint8Array');
  }
  const out = new Uint16Array(pixelCount);
  let pos = 0;
  let bi = 0;
  const blen = bytes.length;
  while (bi + 1 < blen && pos < pixelCount) {
    const w = bytes[bi] | (bytes[bi + 1] << 8);
    bi += 2;
    if (w === 0) {
      if (bi + 1 >= blen) break;
      const run = bytes[bi] | (bytes[bi + 1] << 8);
      bi += 2;
      pos = Math.min(pixelCount, pos + run);
    } else {
      out[pos++] = w;
    }
  }
  return out;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function downsampleDepth(depth, srcW, srcH, step) {
  if (step <= 1) return { data: depth, width: srcW, height: srcH };
  const dstW = Math.ceil(srcW / step);
  const dstH = Math.ceil(srcH / step);
  const out = new Uint16Array(dstW * dstH);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, y * step);
    const srcRow = sy * srcW;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, x * step);
      out[dstRow + x] = depth[srcRow + sx];
    }
  }
  return { data: out, width: dstW, height: dstH };
}

function downsampleRgb(buf, channels, srcW, srcH, step) {
  const dstW = Math.ceil(srcW / step);
  const dstH = Math.ceil(srcH / step);
  const out = new Uint8Array(dstW * dstH * 3);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, y * step);
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, x * step);
      const si = (sy * srcW + sx) * channels;
      const di = (y * dstW + x) * 3;
      out[di] = buf[si];
      out[di + 1] = buf[si + 1];
      out[di + 2] = buf[si + 2];
    }
  }
  return out;
}

function normalizeCameraKeys(cameraKeys) {
  if (!Array.isArray(cameraKeys) || cameraKeys.length === 0) return [];
  return cameraKeys
    .map((k) => {
      const val = k.value ?? k;
      const pos = Array.isArray(val.position) ? val.position.slice(0, 3).map(Number) : [0, 0.1, 1.6];
      const quat = Array.isArray(val.quaternion) ? val.quaternion.slice(0, 4).map(Number) : [0, 0, 0, 1];
      const fov = Number.isFinite(val.fov) ? Number(val.fov) : 50;
      const t = Number.isFinite(k.t) ? Number(k.t) : 0;
      return { t, position: pos, quaternion: quat, fov };
    })
    .sort((a, b) => a.t - b.t);
}

/**
 * Builds a single standalone offline `.html` postcard containing compressed point-cloud frames
 * and an inline zero-CDN WebGL2 + WebXR renderer.
 */
export function buildPostcardHtml({
  title = 'Braindance Postcard',
  frames,
  intrinsics = {},
  cameraKeys = [],
  look = {},
  aspect = null,
  downsample,
  fps = 15,
} = {}) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new TypeError('buildPostcardHtml requires a non-empty frames array');
  }

  const srcW = Math.trunc(intrinsics.width ?? frames[0].width ?? DEPTH_W);
  const srcH = Math.trunc(intrinsics.height ?? frames[0].height ?? DEPTH_H);
  const step = Math.max(1, Math.trunc(downsample ?? (srcW >= 256 ? 2 : 1)));
  const outW = Math.ceil(srcW / step);
  const outH = Math.ceil(srcH / step);

  const scaledIntrinsics = {
    width: outW,
    height: outH,
    fx: (Number(intrinsics.fx) || 366) / step,
    fy: (Number(intrinsics.fy) || 366) / step,
    cx: (Number(intrinsics.cx) || srcW / 2) / step,
    cy: (Number(intrinsics.cy) || srcH / 2) / step,
  };

  const frameRate = Number.isFinite(fps) && fps > 0 ? fps : 15;
  const t0 = Number.isFinite(frames[0].stampMs) ? frames[0].stampMs : null;

  const packedFrames = frames.map((frame, index) => {
    if (!frame || !(frame.depth instanceof Uint16Array)) {
      throw new TypeError(`frame ${index} must carry a depth Uint16Array`);
    }
    const fw = Math.trunc(frame.width ?? srcW);
    const fh = Math.trunc(frame.height ?? srcH);
    const ds = downsampleDepth(frame.depth, fw, fh, step);
    const rle = encodeDepthRle(ds.data);
    const d = bytesToBase64(rle);

    let cFmt = 'none';
    let c = '';
    if (frame.colorJpeg) {
      cFmt = 'jpeg';
      c = typeof frame.colorJpeg === 'string'
        ? frame.colorJpeg.replace(/^data:image\/jpe?g;base64,/, '')
        : bytesToBase64(frame.colorJpeg instanceof Uint8Array
          ? frame.colorJpeg
          : new Uint8Array(frame.colorJpeg));
    } else if (frame.rgba) {
      cFmt = 'rgb';
      c = bytesToBase64(downsampleRgb(frame.rgba, 4, fw, fh, step));
    } else if (frame.rgb) {
      cFmt = 'rgb';
      c = bytesToBase64(downsampleRgb(frame.rgb, 3, fw, fh, step));
    }

    const t = Number.isFinite(frame.t)
      ? Number(frame.t)
      : (t0 !== null && Number.isFinite(frame.stampMs))
        ? Math.max(0, (frame.stampMs - t0) / 1000)
        : index / frameRate;

    return { t, d, cFmt, c };
  });

  const normalizedLook = {
    pointSize: Number.isFinite(look.pointSize) ? Number(look.pointSize) : 6.5,
    nearClip: Number.isFinite(look.nearClip ?? look.near) ? Number(look.nearClip ?? look.near) : FRAMING_DEFAULTS.near,
    farClip: Number.isFinite(look.farClip ?? look.far) ? Number(look.farClip ?? look.far) : FRAMING_DEFAULTS.far,
    cropL: Number.isFinite(look.cropL ?? look.left) ? Number(look.cropL ?? look.left) : FRAMING_DEFAULTS.left,
    cropR: Number.isFinite(look.cropR ?? look.right) ? Number(look.cropR ?? look.right) : FRAMING_DEFAULTS.right,
    cropB: Number.isFinite(look.cropB ?? look.bottom) ? Number(look.cropB ?? look.bottom) : FRAMING_DEFAULTS.bottom,
    cropT: Number.isFinite(look.cropT ?? look.top) ? Number(look.cropT ?? look.top) : FRAMING_DEFAULTS.top,
    cropOn: look.cropOn !== undefined ? Boolean(look.cropOn) : (look.crop !== undefined ? Boolean(look.crop) : true),
    tilt: Number.isFinite(look.tilt) ? Number(look.tilt) : 0,
    roll: Number.isFinite(look.roll) ? Number(look.roll) : 0,
    opacity: Number.isFinite(look.opacity) ? Number(look.opacity) : 1,
    exposure: Number.isFinite(look.exposure) ? Number(look.exposure) : 1.15,
    background: typeof look.background === 'string' ? look.background : '#05070a',
  };

  const payload = {
    title: String(title),
    aspect: Number.isFinite(aspect) && aspect > 0 ? Number(aspect) : null,
    fps: frameRate,
    intrinsics: scaledIntrinsics,
    look: normalizedLook,
    cameraKeys: normalizeCameraKeys(cameraKeys),
    frames: packedFrames,
  };

  const safeTitle = escapeHtml(title);
  const payloadJson = safeJsonForScript(payload);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>${safeTitle}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:#05070a;color:#e6ecf2;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;-webkit-user-select:none;user-select:none}
#wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#05070a}
#stage{display:block;width:100%;height:100%;touch-action:none;cursor:grab}
#stage:active{cursor:grabbing}
#hud{position:fixed;left:12px;bottom:12px;display:flex;gap:6px;align-items:center;z-index:10}
#title{position:fixed;left:12px;top:12px;font-size:12px;letter-spacing:.04em;color:#cfd8e3;opacity:.78;pointer-events:none}
button{appearance:none;background:rgba(12,16,22,.72);color:#e6ecf2;border:1px solid rgba(255,255,255,.18);border-radius:4px;padding:5px 10px;font:inherit;cursor:pointer}
button:hover{border-color:rgba(255,255,255,.45)}
button.on{background:rgba(48,140,185,.42);border-color:rgba(120,210,255,.65)}
#err{position:fixed;inset:0;display:none;align-items:center;justify-content:center;padding:24px;text-align:center;color:#f5a3a3;background:#05070a}
</style>
</head>
<body>
<div id="wrap"><canvas id="stage"></canvas></div>
<div id="title">${safeTitle}</div>
<div id="hud">
  <button id="btn-play" type="button">Pause</button>
  <button id="btn-rail" type="button" class="on">Rail</button>
  <button id="btn-gyro" type="button" hidden>Gyro</button>
  <button id="btn-xr" type="button" hidden>Enter VR</button>
</div>
<div id="err"></div>
<script id="postcard-data" type="application/json">${payloadJson}</script>
<script>
(() => {
  'use strict';
  const DATA = JSON.parse(document.getElementById('postcard-data').textContent);
  const canvas = document.getElementById('stage');
  const errEl = document.getElementById('err');
  const btnPlay = document.getElementById('btn-play');
  const btnRail = document.getElementById('btn-rail');
  const btnGyro = document.getElementById('btn-gyro');
  const btnXr = document.getElementById('btn-xr');

  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.style.display = 'flex';
  };

  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', xrCompatible: true });
  if (!gl) {
    showError('WebGL2 is required to view this postcard.');
    return;
  }

  const W = DATA.intrinsics.width;
  const H = DATA.intrinsics.height;
  const PIXELS = W * H;

  const base64ToBytes = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const decodeRle = (bytes, count) => {
    const out = new Uint16Array(count);
    let pos = 0;
    let bi = 0;
    while (bi + 1 < bytes.length && pos < count) {
      const w = bytes[bi] | (bytes[bi + 1] << 8);
      bi += 2;
      if (w === 0) {
        if (bi + 1 >= bytes.length) break;
        const run = bytes[bi] | (bytes[bi + 1] << 8);
        bi += 2;
        pos = Math.min(count, pos + run);
      } else {
        out[pos++] = w;
      }
    }
    return out;
  };

  const frames = DATA.frames.map((f) => {
    const item = {
      t: f.t,
      depth: decodeRle(base64ToBytes(f.d), PIXELS),
      cFmt: f.cFmt,
      rgb: f.cFmt === 'rgb' ? base64ToBytes(f.c) : null,
      img: null,
      imgReady: false,
    };
    if (f.cFmt === 'jpeg' && f.c) {
      const img = new Image();
      img.onload = () => { item.imgReady = true; };
      img.src = 'data:image/jpeg;base64,' + f.c;
      item.img = img;
    }
    return item;
  });

  const VS = '#version 300 es\\n' +
    'precision highp float;\\n' +
    'precision highp usampler2D;\\n' +
    'uniform usampler2D uDepth;\\n' +
    'uniform vec2 uFocal, uCenter, uRes;\\n' +
    'uniform mat4 uView, uProj;\\n' +
    'uniform mat3 uLevel;\\n' +
    'uniform float uPointSize, uBufH, uNear, uFar, uCropL, uCropR, uCropB, uCropT, uCropOn;\\n' +
    'in vec2 aPx;\\n' +
    'out vec2 vUv;\\n' +
    'out float vDepth;\\n' +
    'void main() {\\n' +
    '  ivec2 px = ivec2(aPx);\\n' +
    '  float mm = float(texelFetch(uDepth, px, 0).r);\\n' +
    '  if (mm <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); gl_PointSize = 0.0; return; }\\n' +
    '  float z = mm * 0.001;\\n' +
    '  vec3 pos = vec3(-(aPx.x + 0.5 - uCenter.x) / uFocal.x * z, -(aPx.y + 0.5 - uCenter.y) / uFocal.y * z, -z);\\n' +
    '  if (uCropOn > 0.5 && (z < uNear || z > uFar || pos.x < uCropL || pos.x > uCropR || pos.y < uCropB || pos.y > uCropT)) {\\n' +
    '    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); gl_PointSize = 0.0; return;\\n' +
    '  }\\n' +
    '  vec3 world = uLevel * pos;\\n' +
    '  vec4 mv = uView * vec4(world, 1.0);\\n' +
    '  gl_Position = uProj * mv;\\n' +
    '  float k = uBufH / 1080.0;\\n' +
    '  gl_PointSize = clamp(uPointSize * k * uProj[1][1] * 0.4663 / max(0.15, -mv.z), 1.0, 64.0);\\n' +
    '  vUv = (aPx + 0.5) / uRes;\\n' +
    '  vDepth = z;\\n' +
    '}';

  const FS = '#version 300 es\\n' +
    'precision highp float;\\n' +
    'uniform sampler2D uColor;\\n' +
    'uniform int uHasColor;\\n' +
    'uniform float uNear, uFar, uOpacity, uExposure;\\n' +
    'in vec2 vUv;\\n' +
    'in float vDepth;\\n' +
    'out vec4 fragColor;\\n' +
    'vec3 depthRamp(float t) {\\n' +
    '  vec3 a = vec3(0.06, 0.10, 0.28);\\n' +
    '  vec3 b = vec3(0.15, 0.72, 0.78);\\n' +
    '  vec3 c = vec3(0.98, 0.78, 0.32);\\n' +
    '  vec3 d = vec3(0.96, 0.29, 0.42);\\n' +
    '  return t < 0.33 ? mix(a, b, t / 0.33) : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33) : mix(c, d, (t - 0.66) / 0.34);\\n' +
    '}\\n' +
    'void main() {\\n' +
    '  vec2 d = gl_PointCoord - 0.5;\\n' +
    '  float r2 = dot(d, d);\\n' +
    '  if (r2 > 0.25) discard;\\n' +
    '  float falloff = smoothstep(0.25, 0.04, r2);\\n' +
    '  float t = clamp((vDepth - uNear) / max(0.001, uFar - uNear), 0.0, 1.0);\\n' +
    '  vec3 col = uHasColor == 1 ? texture(uColor, vUv).rgb : depthRamp(1.0 - t);\\n' +
    '  fragColor = vec4(col * uExposure, uOpacity * falloff);\\n' +
    '}';

  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const pxCoords = new Float32Array(PIXELS * 2);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      pxCoords[i * 2] = x;
      pxCoords[i * 2 + 1] = y;
    }
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, pxCoords, gl.STATIC_DRAW);
  const aPx = gl.getAttribLocation(prog, 'aPx');
  gl.enableVertexAttribArray(aPx);
  gl.vertexAttribPointer(aPx, 2, gl.FLOAT, false, 0, 0);

  const depthTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, depthTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, W, H, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, frames[0].depth);

  const colorTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, colorTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([178, 178, 178, 255]));

  const U = (name) => gl.getUniformLocation(prog, name);
  const uDepth = U('uDepth');
  const uColor = U('uColor');
  const uFocal = U('uFocal');
  const uCenter = U('uCenter');
  const uRes = U('uRes');
  const uView = U('uView');
  const uProj = U('uProj');
  const uLevel = U('uLevel');
  const uPointSize = U('uPointSize');
  const uBufH = U('uBufH');
  const uNear = U('uNear');
  const uFar = U('uFar');
  const uCropL = U('uCropL');
  const uCropR = U('uCropR');
  const uCropB = U('uCropB');
  const uCropT = U('uCropT');
  const uCropOn = U('uCropOn');
  const uHasColor = U('uHasColor');
  const uOpacity = U('uOpacity');
  const uExposure = U('uExposure');

  gl.uniform1i(uDepth, 0);
  gl.uniform1i(uColor, 1);
  gl.uniform2f(uFocal, DATA.intrinsics.fx, DATA.intrinsics.fy);
  gl.uniform2f(uCenter, DATA.intrinsics.cx, DATA.intrinsics.cy);
  gl.uniform2f(uRes, W, H);
  gl.uniform1f(uPointSize, DATA.look.pointSize);
  gl.uniform1f(uNear, DATA.look.nearClip);
  gl.uniform1f(uFar, DATA.look.farClip);
  gl.uniform1f(uCropL, DATA.look.cropL);
  gl.uniform1f(uCropR, DATA.look.cropR);
  gl.uniform1f(uCropB, DATA.look.cropB);
  gl.uniform1f(uCropT, DATA.look.cropT);
  gl.uniform1f(uCropOn, DATA.look.cropOn ? 1 : 0);
  gl.uniform1f(uOpacity, DATA.look.opacity);
  gl.uniform1f(uExposure, DATA.look.exposure);

  // Levelling Rx(tilt) * Rz(roll) as column-major mat3 for GLSL.
  const tiltRad = (DATA.look.tilt * Math.PI) / 180;
  const rollRad = (DATA.look.roll * Math.PI) / 180;
  const ct = Math.cos(tiltRad); const st = Math.sin(tiltRad);
  const cr = Math.cos(rollRad); const sr = Math.sin(rollRad);
  const levelMat3 = new Float32Array([
    cr, ct * sr, st * sr,
    -sr, ct * cr, st * cr,
    0, -st, ct,
  ]);
  gl.uniformMatrix3fv(uLevel, false, levelMat3);

  const hexToRgb = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return [0.02, 0.027, 0.039];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const bg = hexToRgb(DATA.look.background);

  const perspective = (fovDeg, aspect, near, far) => {
    const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  };

  const viewFromPose = (pos, q) => {
    const [x, y, z, w] = q;
    const r00 = 1 - 2 * (y * y + z * z); const r01 = 2 * (x * y - w * z); const r02 = 2 * (x * z + w * y);
    const r10 = 2 * (x * y + w * z); const r11 = 1 - 2 * (x * x + z * z); const r12 = 2 * (y * z - w * x);
    const r20 = 2 * (x * z - w * y); const r21 = 2 * (y * z + w * x); const r22 = 1 - 2 * (x * x + y * y);
    const tx = -(r00 * pos[0] + r10 * pos[1] + r20 * pos[2]);
    const ty = -(r01 * pos[0] + r11 * pos[1] + r21 * pos[2]);
    const tz = -(r02 * pos[0] + r12 * pos[1] + r22 * pos[2]);
    return new Float32Array([
      r00, r01, r02, 0,
      r10, r11, r12, 0,
      r20, r21, r22, 0,
      tx, ty, tz, 1,
    ]);
  };

  const lookAtView = (eye, target) => {
    let fx = eye[0] - target[0]; let fy = eye[1] - target[1]; let fz = eye[2] - target[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    let rx = fz; let ry = 0; let rz = -fx;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; rz /= rl;
    const ux = fy * rz - fz * ry;
    const uy = fz * rx - fx * rz;
    const uz = fx * ry - fy * rx;
    return new Float32Array([
      rx, ux, fx, 0,
      ry, uy, fy, 0,
      rz, uz, fz, 0,
      -(rx * eye[0] + ry * eye[1] + rz * eye[2]),
      -(ux * eye[0] + uy * eye[1] + uz * eye[2]),
      -(fx * eye[0] + fy * eye[1] + fz * eye[2]),
      1,
    ]);
  };

  const slerp = (a, b, t) => {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let bx = b[0]; let by = b[1]; let bz = b[2]; let bw = b[3];
    if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    if (dot > 0.9995) {
      const rx = a[0] + (bx - a[0]) * t;
      const ry = a[1] + (by - a[1]) * t;
      const rz = a[2] + (bz - a[2]) * t;
      const rw = a[3] + (bw - a[3]) * t;
      const l = Math.hypot(rx, ry, rz, rw) || 1;
      return [rx / l, ry / l, rz / l, rw / l];
    }
    const th = Math.acos(Math.min(1, Math.max(-1, dot)));
    const s = Math.sin(th);
    const w0 = Math.sin((1 - t) * th) / s;
    const w1 = Math.sin(t * th) / s;
    return [a[0] * w0 + bx * w1, a[1] * w0 + by * w1, a[2] * w0 + bz * w1, a[3] * w0 + bw * w1];
  };

  const railDuration = (() => {
    const fEnd = frames.length > 1 ? frames[frames.length - 1].t + 1 / DATA.fps : 6;
    const kEnd = DATA.cameraKeys.length > 1 ? DATA.cameraKeys[DATA.cameraKeys.length - 1].t : 0;
    return Math.max(fEnd, kEnd, 0.1);
  })();

  const evalRail = (sec) => {
    const keys = DATA.cameraKeys;
    if (keys.length === 0) {
      const a = (sec / Math.max(railDuration, 6)) * Math.PI * 2;
      const target = [0, 0, -2.2];
      const eye = [Math.sin(a) * 1.4, 0.12 + Math.sin(a * 0.5) * 0.08, -2.2 + Math.cos(a) * 3.6];
      return { view: lookAtView(eye, target), fov: 50 };
    }
    if (keys.length === 1 || sec <= keys[0].t) {
      return { view: viewFromPose(keys[0].position, keys[0].quaternion), fov: keys[0].fov };
    }
    const last = keys[keys.length - 1];
    if (sec >= last.t) {
      return { view: viewFromPose(last.position, last.quaternion), fov: last.fov };
    }
    let idx = 0;
    for (let i = 0; i < keys.length - 1; i++) {
      if (keys[i + 1].t >= sec) { idx = i; break; }
    }
    const k0 = keys[idx];
    const k1 = keys[idx + 1];
    const span = Math.max(1e-6, k1.t - k0.t);
    const u = Math.min(1, Math.max(0, (sec - k0.t) / span));
    const su = u * u * (3 - 2 * u);
    const pos = [
      k0.position[0] + (k1.position[0] - k0.position[0]) * su,
      k0.position[1] + (k1.position[1] - k0.position[1]) * su,
      k0.position[2] + (k1.position[2] - k0.position[2]) * su,
    ];
    const q = slerp(k0.quaternion, k1.quaternion, su);
    const fov = k0.fov + (k1.fov - k0.fov) * su;
    return { view: viewFromPose(pos, q), fov };
  };

  let playing = true;
  let onRail = true;
  let clockSec = 0;
  let lastNow = performance.now();
  let boundFrame = -1;
  let boundColorReady = false;

  const orbit = { yaw: 0, pitch: 0.06, dist: 3.6, target: [0, 0, -2.2], fov: 50 };
  const gyro = { active: false, yaw: 0, pitch: 0, baseAlpha: null, baseBeta: null };

  const setRailMode = (flag) => {
    onRail = flag;
    btnRail.classList.toggle('on', onRail);
  };

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    setRailMode(false);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    orbit.yaw -= dx * 0.006;
    orbit.pitch = Math.max(-1.4, Math.min(1.4, orbit.pitch + dy * 0.006));
  });
  const endDrag = () => { dragging = false; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    setRailMode(false);
    orbit.dist = Math.max(0.4, Math.min(15, orbit.dist * Math.exp(e.deltaY * 0.0012)));
  }, { passive: false });
  canvas.addEventListener('dblclick', () => setRailMode(true));

  btnPlay.addEventListener('click', () => {
    playing = !playing;
    btnPlay.textContent = playing ? 'Pause' : 'Play';
  });
  btnRail.addEventListener('click', () => setRailMode(!onRail));

  const onOrientation = (e) => {
    if (!gyro.active || e.beta === null || e.gamma === null) return;
    if (gyro.baseAlpha === null) { gyro.baseAlpha = e.gamma; gyro.baseBeta = e.beta; }
    const dy = ((e.gamma - gyro.baseAlpha) * Math.PI) / 180;
    const dp = ((e.beta - gyro.baseBeta) * Math.PI) / 180;
    gyro.yaw += (Math.max(-0.5, Math.min(0.5, dy * 0.45)) - gyro.yaw) * 0.15;
    gyro.pitch += (Math.max(-0.35, Math.min(0.35, dp * 0.35)) - gyro.pitch) * 0.15;
  };
  if ('DeviceOrientationEvent' in window) {
    btnGyro.hidden = false;
    btnGyro.addEventListener('click', async () => {
      if (!gyro.active && typeof DeviceOrientationEvent.requestPermission === 'function') {
        try {
          const perm = await DeviceOrientationEvent.requestPermission();
          if (perm !== 'granted') return;
        } catch { return; }
      }
      gyro.active = !gyro.active;
      gyro.baseAlpha = null;
      gyro.baseBeta = null;
      btnGyro.classList.toggle('on', gyro.active);
      if (gyro.active) window.addEventListener('deviceorientation', onOrientation);
      else window.removeEventListener('deviceorientation', onOrientation);
    });
  }

  let xrSession = null;
  let xrRefSpace = null;
  if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      if (ok) btnXr.hidden = false;
    }).catch(() => {});
  }
  btnXr.addEventListener('click', async () => {
    if (xrSession) { await xrSession.end(); return; }
    try {
      await gl.makeXRCompatible();
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
      xrSession = session;
      btnXr.textContent = 'Exit VR';
      btnXr.classList.add('on');
      session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
      xrRefSpace = await session.requestReferenceSpace('local-floor').catch(() => session.requestReferenceSpace('local'));
      session.addEventListener('end', () => {
        xrSession = null;
        xrRefSpace = null;
        btnXr.textContent = 'Enter VR';
        btnXr.classList.remove('on');
        requestAnimationFrame(drawDesktop);
      });
      session.requestAnimationFrame(drawXr);
    } catch (err) {
      showError('WebXR failed: ' + err.message);
    }
  });

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = window.innerWidth;
    let cssH = window.innerHeight;
    if (DATA.aspect) {
      if (cssW / cssH > DATA.aspect) cssW = Math.round(cssH * DATA.aspect);
      else cssH = Math.round(cssW / DATA.aspect);
    }
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
  };
  window.addEventListener('resize', resize);
  resize();

  const uploadFrame = (idx) => {
    const f = frames[idx];
    if (idx !== boundFrame) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RED_INTEGER, gl.UNSIGNED_SHORT, f.depth);
      boundFrame = idx;
      boundColorReady = false;
    }
    if (!boundColorReady) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      if (f.cFmt === 'jpeg' && f.imgReady) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f.img);
        gl.uniform1i(uHasColor, 1);
        boundColorReady = true;
      } else if (f.cFmt === 'rgb' && f.rgb) {
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, W, H, 0, gl.RGB, gl.UNSIGNED_BYTE, f.rgb);
        gl.uniform1i(uHasColor, 1);
        boundColorReady = true;
      } else if (f.cFmt === 'none') {
        gl.uniform1i(uHasColor, 0);
        boundColorReady = true;
      }
    }
  };

  const frameAt = (sec) => {
    if (frames.length <= 1) return 0;
    const loopT = sec % railDuration;
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i].t <= loopT) return i;
    }
    return 0;
  };

  const renderScene = (viewMat, projMat, bufH) => {
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniformMatrix4fv(uView, false, viewMat);
    gl.uniformMatrix4fv(uProj, false, projMat);
    gl.uniform1f(uBufH, bufH);
    gl.enable(gl.DEPTH_TEST);
    gl.drawArrays(gl.POINTS, 0, PIXELS);
  };

  const drawDesktop = (now) => {
    if (xrSession) return;
    const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    if (playing) clockSec = (clockSec + dt) % railDuration;

    uploadFrame(frameAt(clockSec));

    let viewMat;
    let fov;
    if (onRail) {
      const r = evalRail(clockSec);
      viewMat = r.view;
      fov = r.fov;
      if (gyro.active) {
        const cy = Math.cos(gyro.yaw); const sy = Math.sin(gyro.yaw);
        const cp = Math.cos(gyro.pitch); const sp = Math.sin(gyro.pitch);
        const gView = new Float32Array(16);
        for (let col = 0; col < 4; col++) {
          const x = viewMat[col * 4];
          const y = viewMat[col * 4 + 1];
          const z = viewMat[col * 4 + 2];
          const x1 = cy * x + sy * z;
          const z1 = -sy * x + cy * z;
          gView[col * 4] = x1;
          gView[col * 4 + 1] = cp * y - sp * z1;
          gView[col * 4 + 2] = sp * y + cp * z1;
          gView[col * 4 + 3] = viewMat[col * 4 + 3];
        }
        viewMat = gView;
      }
    } else {
      const yaw = orbit.yaw + (gyro.active ? gyro.yaw : 0);
      const pitch = Math.max(-1.45, Math.min(1.45, orbit.pitch + (gyro.active ? gyro.pitch : 0)));
      const cp = Math.cos(pitch);
      const eye = [
        orbit.target[0] + orbit.dist * cp * Math.sin(yaw),
        orbit.target[1] + orbit.dist * Math.sin(pitch),
        orbit.target[2] + orbit.dist * cp * Math.cos(yaw),
      ];
      viewMat = lookAtView(eye, orbit.target);
      fov = orbit.fov;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const projMat = perspective(fov, canvas.width / Math.max(1, canvas.height), 0.05, 60);
    renderScene(viewMat, projMat, canvas.height);
    requestAnimationFrame(drawDesktop);
  };

  const drawXr = (now, xrFrame) => {
    if (!xrSession) return;
    xrSession.requestAnimationFrame(drawXr);
    const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    if (playing) clockSec = (clockSec + dt) % railDuration;
    uploadFrame(frameAt(clockSec));

    const pose = xrFrame.getViewerPose(xrRefSpace);
    if (!pose) return;
    const layer = xrSession.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const view of pose.views) {
      const vp = layer.getViewport(view);
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      renderScene(view.transform.inverse.matrix, view.projectionMatrix, vp.height);
    }
  };

  requestAnimationFrame(drawDesktop);
})();
</script>
</body>
</html>
`;
}
