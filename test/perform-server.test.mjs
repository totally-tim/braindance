// End-to-end checks for the /remote viewfinder page and /perform/pose HTTP + SSE routes
// wired into server/index.js, including the single-URL rule, origin/type guards and shutdown.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_NAMES = ['captures', 'projects', 'presets', 'deliverables', 'effects', 'jobs', 'exports', 'audio'];
const WAIT_MS = 30_000;

let work;
let sample;
const children = new Set();

before(() => {
  work = mkdtempSync(join(tmpdir(), 'braindance-perform-server-'));
  sample = join(work, 'sample.knct');
  execFileSync(process.execPath, [join(REPO, 'tools/make-sample.mjs'), sample, '--frames', '15'], { stdio: 'pipe' });
}, { timeout: 60_000 });

after(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
});

/** Starts server/index.js on port 0 with isolated roots and resolves once its ready line prints. */
async function startServer(name) {
  const base = join(work, name);
  const roots = Object.fromEntries(ROOT_NAMES.map((root) => [root, join(base, root)]));
  const args = [
    join(REPO, 'server/index.js'),
    '--port', '0',
    '--standby-after', '0',
    '--stop-on-stdin',
    '--replay', sample,
    ...ROOT_NAMES.flatMap((root) => [`--${root}`, roots[root]]),
  ];
  const child = spawn(process.execPath, args, { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  child.stdin.on('error', () => {});

  const lines = [];
  const watchers = new Set();
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      lines.push(line);
      for (const watcher of [...watchers]) watcher();
    });
  }
  const exited = new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })));

  const until = (probe, what, ms = WAIT_MS) => new Promise((resolve, reject) => {
    const look = () => {
      const hit = probe(lines);
      if (!hit) return;
      clearTimeout(timer);
      watchers.delete(look);
      resolve(hit);
    };
    const timer = setTimeout(() => {
      watchers.delete(look);
      reject(new Error(`timed out waiting for ${what}; log:\n${lines.slice(-20).join('\n')}`));
    }, ms);
    watchers.add(look);
    look();
  });

  const readyLine = await until((all) => all.find((line) => line.startsWith('[server] ready ')), 'the ready line');
  const ready = JSON.parse(readyLine.slice('[server] ready '.length));
  return {
    child,
    url: ready.url,
    lines,
    stop: (ms = WAIT_MS) => {
      child.stdin.write('stop\n');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`server did not exit within ${ms}ms; log:\n${lines.slice(-20).join('\n')}`));
        }, ms);
        exited.then((result) => { clearTimeout(timer); resolve(result); });
      });
    },
  };
}

test('GET /remote serves viewfinder HTML, /remote.html is 404, /perform/pose relays and guards, and shutdown exits 0', { timeout: 60_000 }, async () => {
  const server = await startServer('perform');
  const { url } = server;

  // 1. /remote serves web/remote.html and /remote.html obeys the single-URL rule.
  const remoteRes = await fetch(`${url}/remote`);
  assert.equal(remoteRes.status, 200);
  assert.match(remoteRes.headers.get('content-type') ?? '', /^text\/html/i);
  const remoteHtml = await remoteRes.text();
  assert.ok(remoteHtml.includes('id="gyroBtn"'), '/remote contains gyro button');
  assert.ok(remoteHtml.includes('id="pad"'), '/remote contains dolly/height pad');
  assert.ok(remoteHtml.includes('id="lensSlider"'), '/remote contains lens slider');
  assert.ok(remoteHtml.includes('id="recBtn"'), '/remote contains record pass button');
  assert.ok(remoteHtml.includes('/perform/pose'), '/remote posts to /perform/pose');

  const htmlFileRes = await fetch(`${url}/remote.html`);
  assert.equal(htmlFileRes.status, 404, 'GET /remote.html must return 404');
  const upperHtmlRes = await fetch(`${url}/REMOTE.HTML`);
  assert.equal(upperHtmlRes.status, 404, 'GET /REMOTE.HTML must return 404');

  // 2. Route table advertises /perform/pose and /perform/pose/events; unknown /perform/* is 404.
  const routesRes = await fetch(`${url}/library/routes`);
  assert.equal(routesRes.status, 200);
  const { routes } = await routesRes.json();
  const poseRoute = routes.find((r) => r.path === '/perform/pose');
  const eventsRoute = routes.find((r) => r.path === '/perform/pose/events');
  assert.ok(poseRoute && poseRoute.read && poseRoute.mutates, '/perform/pose is registered as read + write');
  assert.deepEqual(poseRoute.methods, ['POST']);
  assert.equal(poseRoute.contentType, 'application/json');
  assert.ok(eventsRoute && eventsRoute.read && !eventsRoute.mutates, '/perform/pose/events is registered as read-only');
  assert.equal((await fetch(`${url}/perform/no-such-route`)).status, 404);

  // 3. Initial GET + HEAD on /perform/pose and /perform/pose/events.
  const initialRes = await fetch(`${url}/perform/pose`);
  assert.equal(initialRes.status, 200);
  assert.deepEqual(await initialRes.json(), { pose: null });
  assert.equal((await fetch(`${url}/perform/pose`, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(`${url}/perform/pose/events`, { method: 'HEAD' })).status, 200);

  // 4. Open SSE stream on /perform/pose/events and verify POST broadcasts to it.
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${url}/perform/pose/events`, { signal: sseAbort.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') ?? '', /^text\/event-stream/i);
  const sseReader = sseRes.body.getReader();
  const decoder = new TextDecoder();

  const firstChunk = await sseReader.read();
  assert.equal(firstChunk.done, false);
  assert.match(decoder.decode(firstChunk.value), /: ready/);

  // 5. POST /perform/pose with valid JSON pose -> 200, GET reads it back, SSE delivers it.
  const posePayload = {
    clientId: 'phone-1',
    position: [0.5, 1.2, -2.4],
    quaternion: [0, 0, 0, 1],
    fov: 48,
    focalMm: 35,
    dolly: 0.25,
    vertical: -0.1,
    command: 'mark',
  };
  const postRes = await fetch(`${url}/perform/pose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify(posePayload),
  });
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(postJson.seq, 1);
  assert.deepEqual(postJson.pose.position, [0.5, 1.2, -2.4]);
  assert.equal(postJson.pose.fov, 48);
  assert.equal(postJson.pose.command, 'mark');

  const getRes = await fetch(`${url}/perform/pose`);
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.pose.seq, 1);
  assert.deepEqual(getJson.pose.position, [0.5, 1.2, -2.4]);
  assert.equal(getJson.pose.focalMm, 35);
  assert.equal(getJson.pose.clientId, 'phone-1');

  const eventChunk = await sseReader.read();
  assert.equal(eventChunk.done, false);
  const eventText = decoder.decode(eventChunk.value);
  assert.match(eventText, /^data: /);
  const eventPose = JSON.parse(eventText.replace(/^data:\s*/, '').trim());
  assert.equal(eventPose.seq, 1);
  assert.equal(eventPose.fov, 48);

  // 6. POST /perform/pose with invalid payloads -> 400.
  for (const badBody of [{}, { fov: 999 }, { position: [1, 2] }, { command: 'explode' }]) {
    const badRes = await fetch(`${url}/perform/pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badBody),
    });
    assert.equal(badRes.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
    const errJson = await badRes.json();
    assert.equal(typeof errJson.error, 'string');
  }

  // 7. Guard checks: wrong Content-Type (415), cross-origin (403), disallowed method (405).
  const wrongTypeRes = await fetch(`${url}/perform/pose`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ fov: 45 }),
  });
  assert.equal(wrongTypeRes.status, 415);

  const crossOriginRes = await fetch(`${url}/perform/pose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.invalid' },
    body: JSON.stringify({ fov: 45 }),
  });
  assert.equal(crossOriginRes.status, 403);

  const badMethodRes = await fetch(`${url}/perform/pose`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(badMethodRes.status, 405);

  // 8. Clean shutdown closes the active SSE stream and exits 0.
  const stopPromise = server.stop();
  const closedChunk = await sseReader.read().catch(() => ({ done: true }));
  assert.equal(closedChunk.done, true, 'SSE stream ends when performRelay.close() runs on shutdown');
  sseAbort.abort();
  const { code, signal } = await stopPromise;
  assert.deepEqual([code, signal], [0, null]);
});
