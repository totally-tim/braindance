// Self-contained UI builder for Axis 1 performance controls:
// Gamepad flight + camera pass recording, Phone Remote URL + toggle,
// WebMIDI Learn + bindings + MIDI pass recording, and Body Telekinesis.

const PERFORM_STYLE_ID = 'braindancePerformStyles';

const PERFORM_CSS = `
.perform-panel { display: flex; flex-direction: column; gap: 12px; color: var(--ink, #e8ecf1); font: 11px/1.4 "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
.perform-section { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--line, rgba(255, 255, 255, 0.1)); }
.perform-section:first-child { border-top: 0; padding-top: 0; }
.perform-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.perform-title { margin: 0; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ink, #e8ecf1); }
.perform-status { color: var(--dim, #7d8794); font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.perform-status[data-state="active"] { color: var(--accent, #5ad1c4); }
.perform-status[data-state="error"] { color: var(--warn, #f0b04a); }
.perform-row { display: flex; align-items: center; gap: 6px; }
.perform-row > * { min-width: 0; }
.perform-panel select[data-role="trigger-mode"] { flex: 0 0 auto; }
.perform-panel button, .perform-panel select, .perform-panel input[type="text"] {
  border: 1px solid var(--line, rgba(255, 255, 255, 0.14));
  background: var(--paper-2, #151920);
  color: var(--ink, #e8ecf1);
  font: inherit;
  padding: 5px 8px;
}
.perform-panel button { cursor: pointer; touch-action: manipulation; }
.perform-panel button:disabled { opacity: 0.4; cursor: default; }
.perform-panel button[aria-pressed="true"] { background: var(--accent, #5ad1c4); border-color: var(--accent, #5ad1c4); color: #04231f; }
.perform-panel button.perform-rec[aria-pressed="true"] { background: var(--red, #cc3333); border-color: var(--red, #cc3333); color: #ffffff; }
.perform-grow { flex: 1 1 auto; }
.perform-bindings { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.perform-binding { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 6px; background: var(--paper-1, #0d1014); border: 1px solid var(--line, rgba(255, 255, 255, 0.08)); }
.perform-binding-empty { color: var(--dim, #7d8794); font-size: 10px; }
.perform-check { display: inline-flex; align-items: center; gap: 4px; color: var(--dim, #7d8794); cursor: pointer; }
.perform-readout { font-variant-numeric: tabular-nums; color: var(--dim, #7d8794); font-size: 10px; }
`;

function ensureStyles(doc) {
  if (!doc || !doc.head || typeof doc.getElementById !== 'function') return;
  if (doc.getElementById(PERFORM_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PERFORM_STYLE_ID;
  style.textContent = PERFORM_CSS;
  doc.head.appendChild(style);
}

function el(doc, tag, attrs = {}, text = null) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function formatBinding(b) {
  const ch = `CH${(b.channel ?? 0) + 1}`;
  if (b.type === 'cc') return `${ch} CC${b.number} -> ${b.label ?? b.id}`;
  const kind = b.kind === 'preset' ? 'Preset' : 'Hold';
  return `${ch} N${b.number} (${kind}) -> ${b.label ?? b.presetName ?? b.id}`;
}

/**
 * Builds the Performance controls panel (Gamepad, Phone Remote, WebMIDI, Body Telekinesis)
 * with plain labels and live state readouts. Returns `{ root, paint, setRemoteUrl, destroy }`.
 */
export function createPerformPanel(ctx = {}) {
  const doc = ctx.doc ?? (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('createPerformPanel requires a document');
  ensureStyles(doc);

  const listeners = [];
  const on = (target, type, handler) => {
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  };

  let remoteUrl = ctx.remoteUrl
    ?? (typeof location !== 'undefined' && location.origin ? `${location.origin}/remote` : '/remote');
  let copyTimer = null;

  const root = el(doc, 'section', { className: 'perform-panel', 'aria-label': 'Performance controls' });

  // 1. Gamepad + Camera Pass Recorder
  const gpSection = el(doc, 'div', { className: 'perform-section', 'data-section': 'gamepad' });
  const gpHead = el(doc, 'div', { className: 'perform-head' });
  const gpTitle = el(doc, 'h2', { className: 'perform-title' }, 'Gamepad');
  const gpStatus = el(doc, 'span', { className: 'perform-status', 'data-role': 'gamepad-status' }, 'No gamepad');
  gpHead.append(gpTitle, gpStatus);

  const gpRow = el(doc, 'div', { className: 'perform-row' });
  const gpTrigger = el(doc, 'select', { 'aria-label': 'Trigger mode', 'data-role': 'trigger-mode' });
  gpTrigger.append(
    el(doc, 'option', { value: 'climb' }, 'Triggers: Climb'),
    el(doc, 'option', { value: 'zoom' }, 'Triggers: Zoom'),
  );
  const camRecBtn = el(doc, 'button', {
    type: 'button',
    className: 'perform-rec perform-grow',
    'aria-pressed': 'false',
    'data-role': 'camera-record',
  }, 'Record Camera Pass');
  gpRow.append(gpTrigger, camRecBtn);
  gpSection.append(gpHead, gpRow);

  // 2. Phone Remote
  const remSection = el(doc, 'div', { className: 'perform-section', 'data-section': 'remote' });
  const remHead = el(doc, 'div', { className: 'perform-head' });
  const remTitle = el(doc, 'h2', { className: 'perform-title' }, 'Phone Remote');
  const remStatus = el(doc, 'span', { className: 'perform-status', 'data-role': 'remote-status' }, 'Idle');
  remHead.append(remTitle, remStatus);

  const remUrlRow = el(doc, 'div', { className: 'perform-row' });
  const remUrlInput = el(doc, 'input', {
    type: 'text',
    className: 'perform-grow',
    readonly: 'readonly',
    'aria-label': 'Phone remote URL',
    'data-role': 'remote-url',
  });
  remUrlInput.value = remoteUrl;
  const remCopyBtn = el(doc, 'button', { type: 'button', 'data-role': 'remote-copy' }, 'Copy');
  remUrlRow.append(remUrlInput, remCopyBtn);

  const remToggleBtn = el(doc, 'button', {
    type: 'button',
    'aria-pressed': 'false',
    'data-role': 'remote-toggle',
  }, 'Remote Camera');
  remSection.append(remHead, remUrlRow, remToggleBtn);

  // 3. WebMIDI
  const midiSection = el(doc, 'div', { className: 'perform-section', 'data-section': 'midi' });
  const midiHead = el(doc, 'div', { className: 'perform-head' });
  const midiTitle = el(doc, 'h2', { className: 'perform-title' }, 'MIDI');
  const midiStatus = el(doc, 'span', { className: 'perform-status', 'data-role': 'midi-status' }, 'Disconnected');
  midiHead.append(midiTitle, midiStatus);

  const midiConnRow = el(doc, 'div', { className: 'perform-row' });
  const midiConnectBtn = el(doc, 'button', { type: 'button', 'data-role': 'midi-connect' }, 'Connect');
  const midiParamSelect = el(doc, 'select', {
    className: 'perform-grow',
    'aria-label': 'MIDI target parameter',
    'data-role': 'midi-param',
  });
  midiConnRow.append(midiConnectBtn, midiParamSelect);

  const midiActionRow = el(doc, 'div', { className: 'perform-row' });
  const midiLearnBtn = el(doc, 'button', {
    type: 'button',
    className: 'perform-grow',
    'aria-pressed': 'false',
    'data-role': 'midi-learn',
  }, 'MIDI Learn');
  const midiRecBtn = el(doc, 'button', {
    type: 'button',
    className: 'perform-rec perform-grow',
    'aria-pressed': 'false',
    'data-role': 'midi-record',
  }, 'Record MIDI Pass');
  midiActionRow.append(midiLearnBtn, midiRecBtn);

  const midiList = el(doc, 'ul', { className: 'perform-bindings', 'data-role': 'midi-bindings' });
  midiSection.append(midiHead, midiConnRow, midiActionRow, midiList);

  // 4. Body Telekinesis
  const tkSection = el(doc, 'div', { className: 'perform-section', 'data-section': 'telekinesis' });
  const tkHead = el(doc, 'div', { className: 'perform-head' });
  const tkTitle = el(doc, 'h2', { className: 'perform-title' }, 'Telekinesis');
  const tkReadout = el(doc, 'span', { className: 'perform-readout', 'data-role': 'telekinesis-readout' }, 'Off');
  tkHead.append(tkTitle, tkReadout);

  const tkToggleBtn = el(doc, 'button', {
    type: 'button',
    'aria-pressed': 'false',
    'data-role': 'telekinesis-toggle',
  }, 'Follow closest point');

  const tkOptRow = el(doc, 'div', { className: 'perform-row' });
  const softLabel = el(doc, 'label', { className: 'perform-check' });
  const softInput = el(doc, 'input', { type: 'checkbox', 'data-role': 'telekinesis-soft' });
  softLabel.append(softInput, el(doc, 'span', {}, 'Falloff'));

  const latticeLabel = el(doc, 'label', { className: 'perform-check' });
  const latticeInput = el(doc, 'input', { type: 'checkbox', 'data-role': 'telekinesis-lattice' });
  latticeLabel.append(latticeInput, el(doc, 'span', {}, 'Lattice'));

  tkOptRow.append(softLabel, latticeLabel);
  tkSection.append(tkHead, tkToggleBtn, tkOptRow);

  root.append(gpSection, remSection, midiSection, tkSection);
  if (ctx.container && typeof ctx.container.appendChild === 'function') {
    ctx.container.appendChild(root);
  }

  let paramCache = [];

  const syncParamOptions = () => {
    const specs = typeof ctx.getParams === 'function' ? (ctx.getParams() ?? []) : [];
    paramCache = specs;
    const prev = midiParamSelect.value;
    midiParamSelect.replaceChildren(
      ...(specs.length
        ? specs.map((p) => el(doc, 'option', { value: p.id }, p.label ?? p.id))
        : [el(doc, 'option', { value: '' }, 'No parameters')]),
    );
    if (prev && specs.some((p) => p.id === prev)) midiParamSelect.value = prev;
    midiParamSelect.disabled = specs.length === 0;
  };

  on(gpTrigger, 'change', () => {
    ctx.gamepad?.setTriggerMode?.(gpTrigger.value);
    ctx.onTriggerModeChange?.(gpTrigger.value);
    paint();
  });

  on(camRecBtn, 'click', () => {
    ctx.onToggleCameraRecord?.();
    paint();
  });

  on(remCopyBtn, 'click', async () => {
    const clip = ctx.clipboard ?? (typeof navigator !== 'undefined' ? navigator.clipboard : null);
    if (clip && typeof clip.writeText === 'function') {
      try {
        await clip.writeText(remoteUrl);
        remCopyBtn.textContent = 'Copied';
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { remCopyBtn.textContent = 'Copy'; }, 1200);
      } catch {
        remCopyBtn.textContent = 'Failed';
      }
    }
  });

  on(remToggleBtn, 'click', () => {
    ctx.onToggleRemote?.();
    paint();
  });

  on(midiConnectBtn, 'click', async () => {
    if (ctx.midi?.connect) await ctx.midi.connect();
    else if (ctx.onMidiConnect) await ctx.onMidiConnect();
    paint();
  });

  on(midiLearnBtn, 'click', () => {
    if (!ctx.midi) return;
    if (ctx.midi.learningTarget?.()) {
      ctx.midi.cancelLearn();
    } else {
      const picked = paramCache.find((p) => p.id === midiParamSelect.value);
      if (picked) {
        ctx.midi.startLearn({
          kind: 'cc',
          id: picked.id,
          min: picked.min,
          max: picked.max,
          step: picked.step ?? 0,
          label: picked.label ?? picked.id,
        });
      }
    }
    paint();
  });

  on(midiRecBtn, 'click', () => {
    if (ctx.onToggleMidiRecord) {
      ctx.onToggleMidiRecord();
    } else if (ctx.midi) {
      if (ctx.midi.isRecording()) ctx.midi.stopRecording();
      else ctx.midi.startRecording();
    }
    paint();
  });

  on(tkToggleBtn, 'click', () => {
    if (ctx.telekinesis) {
      ctx.telekinesis.setEnabled(!ctx.telekinesis.isEnabled());
      ctx.onTelekinesisChange?.(ctx.telekinesis.isEnabled());
    } else {
      ctx.onToggleTelekinesis?.();
    }
    paint();
  });

  on(softInput, 'change', () => {
    ctx.telekinesis?.setOptions?.({ mapSoft: softInput.checked });
    paint();
  });

  on(latticeInput, 'change', () => {
    ctx.telekinesis?.setOptions?.({ mapLattice: latticeInput.checked });
    paint();
  });

  function paint() {
    // Gamepad
    const gp = ctx.gamepad?.status?.() ?? ctx.getGamepadStatus?.() ?? null;
    if (gp?.connected) {
      gpStatus.textContent = `${gp.id || 'Gamepad'} · ${gp.speedMultiplier ?? 1}x`;
      gpStatus.setAttribute('data-state', 'active');
    } else {
      gpStatus.textContent = 'No gamepad';
      gpStatus.setAttribute('data-state', 'idle');
    }
    if (gp?.triggerMode) gpTrigger.value = gp.triggerMode;

    const camRec = Boolean(ctx.cameraRecorder?.isRecording?.() ?? ctx.isCameraRecording?.());
    const samples = ctx.cameraRecorder?.sampleCount?.() ?? 0;
    camRecBtn.setAttribute('aria-pressed', String(camRec));
    camRecBtn.textContent = camRec ? `Stop Camera Pass (${samples})` : 'Record Camera Pass';

    // Phone Remote
    const rem = ctx.remote?.status?.() ?? ctx.getRemoteStatus?.() ?? null;
    const remRunning = Boolean(rem?.running);
    remToggleBtn.setAttribute('aria-pressed', String(remRunning));
    if (rem?.connected) {
      remStatus.textContent = 'Live';
      remStatus.setAttribute('data-state', 'active');
    } else if (remRunning) {
      remStatus.textContent = 'Listening';
      remStatus.setAttribute('data-state', 'idle');
    } else {
      remStatus.textContent = 'Idle';
      remStatus.setAttribute('data-state', 'idle');
    }

    // WebMIDI
    syncParamOptions();
    const ms = ctx.midi?.status?.() ?? null;
    if (ms) {
      if (ms.error) {
        midiStatus.textContent = ms.error;
        midiStatus.setAttribute('data-state', 'error');
      } else if (ms.connected) {
        midiStatus.textContent = `${ms.inputCount} input${ms.inputCount === 1 ? '' : 's'}`;
        midiStatus.setAttribute('data-state', 'active');
      } else {
        midiStatus.textContent = 'Disconnected';
        midiStatus.setAttribute('data-state', 'idle');
      }
      midiConnectBtn.textContent = ms.connected ? 'Reconnect' : 'Connect';
      const isLearning = Boolean(ms.learning);
      midiLearnBtn.setAttribute('aria-pressed', String(isLearning));
      midiLearnBtn.textContent = isLearning ? 'Cancel Learn' : 'MIDI Learn';
      midiLearnBtn.disabled = !isLearning && paramCache.length === 0;

      const isMidiRec = Boolean(ms.recording);
      midiRecBtn.setAttribute('aria-pressed', String(isMidiRec));
      midiRecBtn.textContent = isMidiRec ? 'Stop MIDI Pass' : 'Record MIDI Pass';

      const bindings = ctx.midi.getBindings?.() ?? [];
      if (bindings.length === 0) {
        midiList.replaceChildren(el(doc, 'li', { className: 'perform-binding-empty' }, 'No bindings'));
      } else {
        midiList.replaceChildren(...bindings.map((b) => {
          const item = el(doc, 'li', { className: 'perform-binding' });
          const text = el(doc, 'span', {}, formatBinding(b));
          const rm = el(doc, 'button', { type: 'button', 'data-unbind': b.key }, 'Remove');
          rm.addEventListener('click', () => {
            ctx.midi.unbind(b.key);
            paint();
          });
          item.append(text, rm);
          return item;
        }));
      }
    }

    // Body Telekinesis
    const tkOn = Boolean(ctx.telekinesis?.isEnabled?.());
    tkToggleBtn.setAttribute('aria-pressed', String(tkOn));
    const tkOpts = ctx.telekinesis?.getOptions?.();
    if (tkOpts) {
      softInput.checked = Boolean(tkOpts.mapSoft);
      latticeInput.checked = Boolean(tkOpts.mapLattice);
    }
    const tkState = ctx.telekinesis?.lastState?.();
    if (!tkOn) {
      tkReadout.textContent = 'Off';
    } else if (tkState?.found && Array.isArray(tkState.position)) {
      const [x, y, z] = tkState.position;
      tkReadout.textContent = `${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`;
    } else {
      tkReadout.textContent = 'No target';
    }
  }

  function setRemoteUrl(nextUrl) {
    remoteUrl = String(nextUrl ?? '');
    remUrlInput.value = remoteUrl;
  }

  function destroy() {
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
    for (const [target, type, handler] of listeners) {
      target.removeEventListener(type, handler);
    }
    listeners.length = 0;
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  paint();
  return { root, paint, setRemoteUrl, destroy };
}
