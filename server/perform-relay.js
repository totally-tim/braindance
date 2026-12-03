// Stateful pose relay for mobile/remote camera controllers over HTTP and SSE.

export const MAX_POSE_BODY_BYTES = 8192;
export const POSE_COMMANDS = Object.freeze(['play', 'record', 'mark', 'reset']);

const MAX_COORD_M = 1000;
const MAX_OFFSET_M = 100;
const MIN_FOV_DEG = 5;
const MAX_FOV_DEG = 160;
const MIN_FOCAL_MM = 8;
const MAX_FOCAL_MM = 300;
const MAX_CLIENT_ID_LEN = 64;

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function checkFiniteInRange(value, lo, hi, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `${name} must be a finite number`;
  }
  if (value < lo || value > hi) {
    return `${name} must be between ${lo} and ${hi}`;
  }
  return null;
}

/** Validates and normalizes an incoming pose payload. Returns `{ ok, pose }` or `{ ok: false, error }`. */
export function validatePosePayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'pose payload must be a JSON object' };
  }

  const pose = {};
  let hasPoseField = false;

  if (body.position !== undefined) {
    if (!Array.isArray(body.position) || body.position.length !== 3) {
      return { ok: false, error: 'position must be a 3-number array [x, y, z]' };
    }
    const pos = [];
    for (let i = 0; i < 3; i++) {
      const err = checkFiniteInRange(body.position[i], -MAX_COORD_M, MAX_COORD_M, `position[${i}]`);
      if (err) return { ok: false, error: err };
      pos.push(body.position[i]);
    }
    pose.position = pos;
    hasPoseField = true;
  }

  if (body.quaternion !== undefined) {
    if (!Array.isArray(body.quaternion) || body.quaternion.length !== 4) {
      return { ok: false, error: 'quaternion must be a 4-number array [x, y, z, w]' };
    }
    const q = [];
    for (let i = 0; i < 4; i++) {
      const err = checkFiniteInRange(body.quaternion[i], -1e6, 1e6, `quaternion[${i}]`);
      if (err) return { ok: false, error: err };
      q.push(body.quaternion[i]);
    }
    const len = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!Number.isFinite(len) || len < 1e-6) {
      return { ok: false, error: 'quaternion cannot be zero length' };
    }
    pose.quaternion = [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
    hasPoseField = true;
  }

  if (body.euler !== undefined) {
    if (!isPlainObject(body.euler)) {
      return { ok: false, error: 'euler must be an object with alpha, beta, gamma' };
    }
    const euler = {};
    for (const axis of ['alpha', 'beta', 'gamma']) {
      const err = checkFiniteInRange(body.euler[axis], -720, 720, `euler.${axis}`);
      if (err) return { ok: false, error: err };
      euler[axis] = body.euler[axis];
    }
    if (body.euler.screen !== undefined) {
      const err = checkFiniteInRange(body.euler.screen, -360, 360, 'euler.screen');
      if (err) return { ok: false, error: err };
      euler.screen = body.euler.screen;
    }
    pose.euler = euler;
    hasPoseField = true;
  }

  if (body.fov !== undefined) {
    const err = checkFiniteInRange(body.fov, MIN_FOV_DEG, MAX_FOV_DEG, 'fov');
    if (err) return { ok: false, error: err };
    pose.fov = body.fov;
    hasPoseField = true;
  }

  if (body.focalMm !== undefined) {
    const err = checkFiniteInRange(body.focalMm, MIN_FOCAL_MM, MAX_FOCAL_MM, 'focalMm');
    if (err) return { ok: false, error: err };
    pose.focalMm = body.focalMm;
    hasPoseField = true;
  }

  if (body.dolly !== undefined) {
    const err = checkFiniteInRange(body.dolly, -MAX_OFFSET_M, MAX_OFFSET_M, 'dolly');
    if (err) return { ok: false, error: err };
    pose.dolly = body.dolly;
    hasPoseField = true;
  }

  if (body.vertical !== undefined) {
    const err = checkFiniteInRange(body.vertical, -MAX_OFFSET_M, MAX_OFFSET_M, 'vertical');
    if (err) return { ok: false, error: err };
    pose.vertical = body.vertical;
    hasPoseField = true;
  }

  if (body.command !== undefined && body.command !== null) {
    if (typeof body.command !== 'string' || !POSE_COMMANDS.includes(body.command)) {
      return { ok: false, error: `command must be one of ${POSE_COMMANDS.join(', ')}` };
    }
    pose.command = body.command;
    hasPoseField = true;
  }

  if (body.clientId !== undefined) {
    if (typeof body.clientId !== 'string' || body.clientId.length === 0 || body.clientId.length > MAX_CLIENT_ID_LEN) {
      return { ok: false, error: `clientId must be a non-empty string up to ${MAX_CLIENT_ID_LEN} characters` };
    }
    pose.clientId = body.clientId;
  }

  if (!hasPoseField) {
    return { ok: false, error: 'pose payload carries no recognized pose or command field' };
  }

  return { ok: true, pose };
}

function writeJson(res, status, data) {
  const payload = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-cache',
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (status, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.status = status;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        fail(413, `pose payload exceeds ${maxBytes} bytes`);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        const err = new Error('pose payload body is empty');
        err.status = 400;
        reject(err);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('pose payload is not valid JSON');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', (err) => fail(400, err.message));
  });
}

function cloneState(state) {
  if (!state) return null;
  return {
    ...state,
    ...(state.position ? { position: [...state.position] } : {}),
    ...(state.quaternion ? { quaternion: [...state.quaternion] } : {}),
    ...(state.euler ? { euler: { ...state.euler } } : {}),
  };
}

/**
 * Tiny stateful pose relay handling `/perform/pose` (GET latest, POST update,
 * SSE stream `/perform/pose/events` or `Accept: text/event-stream`, and broadcast callbacks).
 */
export function createPerformRelay({
  onUpdate = null,
  maxClients = 16,
  maxBodyBytes = MAX_POSE_BODY_BYTES,
  now = () => Date.now(),
} = {}) {
  let state = null;
  let seq = 0;
  let commandSeq = 0;
  const listeners = new Set();
  const sseClients = new Set();

  function broadcast(snapshot) {
    const line = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of sseClients) {
      try {
        if (res.writableEnded || res.destroyed) {
          sseClients.delete(res);
          continue;
        }
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
    if (typeof onUpdate === 'function') onUpdate(cloneState(snapshot));
    for (const fn of listeners) {
      try {
        fn(cloneState(snapshot));
      } catch {
        // One faulty subscriber must not break the relay.
      }
    }
  }

  function update(payload) {
    const checked = validatePosePayload(payload);
    if (!checked.ok) return checked;
    seq += 1;
    const next = {
      ...(state ?? {}),
      ...checked.pose,
      seq,
      updatedAt: now(),
    };
    if (checked.pose.command) {
      commandSeq += 1;
      next.command = checked.pose.command;
      next.commandSeq = commandSeq;
    } else {
      delete next.command;
    }
    state = next;
    const snapshot = cloneState(state);
    broadcast(snapshot);
    return { ok: true, state: snapshot };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') throw new TypeError('subscribe requires a function');
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function openSse(req, res) {
    if (sseClients.size >= maxClients) {
      writeJson(res, 503, { error: 'too many pose stream subscribers' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    sseClients.add(res);
    if (state) {
      res.write(`data: ${JSON.stringify(cloneState(state))}\n\n`);
    } else {
      res.write(': ready\n\n');
    }
    const cleanup = () => { sseClients.delete(res); };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  async function handleHttp(req, res) {
    const pathname = (req.url ?? '/perform/pose').split('?')[0];
    const accept = String(req.headers?.accept ?? '');

    if (req.method === 'GET') {
      if (pathname.endsWith('/events') || accept.includes('text/event-stream')) {
        openSse(req, res);
        return;
      }
      writeJson(res, 200, { pose: cloneState(state) });
      return;
    }

    if (req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (err) {
        writeJson(res, err.status ?? 400, { error: err.message });
        return;
      }
      const result = update(body);
      if (!result.ok) {
        writeJson(res, 400, { error: result.error });
        return;
      }
      writeJson(res, 200, { ok: true, seq: result.state.seq, pose: result.state });
      return;
    }

    res.setHeader('Allow', 'GET, POST');
    writeJson(res, 405, { error: `${req.method} is not allowed on /perform/pose` });
  }

  function close() {
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    listeners.clear();
  }

  return {
    update,
    latest: () => cloneState(state),
    subscribe,
    handleHttp,
    close,
    clientCount: () => sseClients.size,
  };
}
