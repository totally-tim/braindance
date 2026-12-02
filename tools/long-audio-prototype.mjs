#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MAX_EXPORT_SECONDS } from '../server/export.js';
import { AUDIO_RATE } from '../web/audio-source.js';

const FRAME_BYTES = 4;
const HEADER_BYTES = 44;
const FRAMES = MAX_EXPORT_SECONDS * AUDIO_RATE;
const FILE_BYTES = HEADER_BYTES + FRAMES * FRAME_BYTES;
const EXPORT_FRAMES = 2 * AUDIO_RATE;
const READ_BYTES = 64 * 1024;

function wavHeader(frames) {
  const bytes = Buffer.alloc(HEADER_BYTES);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(HEADER_BYTES - 8 + frames * FRAME_BYTES, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(AUDIO_RATE, 24);
  bytes.writeUInt32LE(AUDIO_RATE * FRAME_BYTES, 28);
  bytes.writeUInt16LE(FRAME_BYTES, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(frames * FRAME_BYTES, 40);
  return bytes;
}

function tone(bytes, leftHz, rightHz, level) {
  for (let frame = 0; frame < AUDIO_RATE; frame++) {
    const phase = 2 * Math.PI * frame / AUDIO_RATE;
    bytes.writeInt16LE(Math.round(level * Math.sin(leftHz * phase)), frame * FRAME_BYTES);
    bytes.writeInt16LE(Math.round(level * Math.sin(rightHz * phase)), frame * FRAME_BYTES + 2);
  }
}

async function writeAt(file, bytes, position) {
  const { bytesWritten } = await file.write(bytes, 0, bytes.length, position);
  if (bytesWritten !== bytes.length) throw new Error(`fixture write stopped at byte ${position + bytesWritten}`);
}

async function makeFixture(path) {
  const file = await open(path, 'wx');
  try {
    // Holes read as zero PCM. The header and one second of samples are the only generation buffers.
    await file.truncate(FILE_BYTES);
    await writeAt(file, wavHeader(FRAMES), 0);
    const second = Buffer.alloc(AUDIO_RATE * FRAME_BYTES);
    tone(second, 211, 307, 8000);
    await writeAt(file, second, HEADER_BYTES);
    for (let i = 0; i < 12; i++) {
      tone(second, 997, 3001, 8000 + 700 * i);
      await writeAt(file, second, FILE_BYTES - (12 - i) * second.length);
    }
  } finally {
    await file.close();
  }
}

function byteWindow(range) {
  if (range === undefined) return { start: 0, end: FILE_BYTES - 1 };
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const first = Number(parts[1]);
  const last = parts[2] ? Number(parts[2]) : FILE_BYTES - 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  if (!parts[1]) return last ? { start: Math.max(0, FILE_BYTES - last), end: FILE_BYTES - 1 } : null;
  if (first >= FILE_BYTES || last < first) return null;
  return { start: first, end: Math.min(last, FILE_BYTES - 1) };
}

function report(event) {
  if (process.connected) process.send(event);
  else if (!process.send && event.kind !== 'ready') console.log(JSON.stringify(event));
}

async function streamWindow(req, res, fixture, window, event) {
  const stream = createReadStream(fixture, { ...window, highWaterMark: READ_BYTES });
  try {
    await pipeline(stream, res);
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
  } finally {
    report({ ...event, method: req.method, ...window, fileBytesRead: stream.bytesRead, complete: res.writableFinished });
  }
}

async function serve(req, res, fixture, page) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
  }
  if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
  if (path === '/fixture.wav') {
    const requested = req.headers.range;
    const window = byteWindow(requested);
    const headers = { 'Accept-Ranges': 'bytes', 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' };
    if (!window) return res.writeHead(416, { ...headers, 'Content-Range': `bytes */${FILE_BYTES}` }).end();
    const status = requested === undefined ? 200 : 206;
    const length = window.end - window.start + 1;
    const contentRange = status === 206 ? `bytes ${window.start}-${window.end}/${FILE_BYTES}` : null;
    res.writeHead(status, { ...headers, 'Content-Length': length, ...(contentRange && { 'Content-Range': contentRange }) });
    if (req.method === 'HEAD') return res.end();
    return streamWindow(req, res, fixture, window, { kind: 'media', status, requested, contentRange,
      contentLength: length, agent: req.headers['user-agent'] });
  }
  if (path === '/excerpt.wav') {
    const value = url.searchParams.get('start');
    const seconds = Number(value);
    if (!value?.trim() || !Number.isFinite(seconds) || seconds < 0 || seconds >= MAX_EXPORT_SECONDS) {
      return res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Start must be inside the audio.');
    }
    const firstFrame = Math.floor(seconds * AUDIO_RATE);
    const frames = Math.min(EXPORT_FRAMES, FRAMES - firstFrame);
    const start = HEADER_BYTES + firstFrame * FRAME_BYTES;
    const end = start + frames * FRAME_BYTES - 1;
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': HEADER_BYTES + frames * FRAME_BYTES,
      'Content-Disposition': 'attachment; filename="braindance-excerpt.wav"', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    res.write(wavHeader(frames));
    return streamWindow(req, res, fixture, { start, end }, { kind: 'export', firstFrame, frames });
  }
  return res.writeHead(404).end();
}

const scratch = await mkdtemp(join(tmpdir(), 'braindance-long-audio-'));
const fixture = join(scratch, 'fixture.wav');
let server;
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'disconnect']) process.once(signal, () => stop.abort());
try {
  await makeFixture(fixture);
  const page = await readFile(new URL('./long-audio.html', import.meta.url));
  const { size, blocks } = await stat(fixture);
  stop.signal.throwIfAborted();
  const responses = new Set();
  server = createServer((req, res) => {
    const response = serve(req, res, fixture, page).catch((err) => {
      console.error(err);
      if (res.headersSent) res.destroy(err);
      else res.writeHead(500).end();
    }).finally(() => responses.delete(response));
    responses.add(response);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  report({ kind: 'ready', origin, size, allocatedBytes: blocks * 512, generationBufferBytes: AUDIO_RATE * FRAME_BYTES + HEADER_BYTES });
  console.log(`Long audio prototype at ${origin}`);
  if (!stop.signal.aborted) await new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }));
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await Promise.all(responses);
} finally {
  await rm(scratch, { recursive: true, force: true });
  if (process.connected) process.disconnect();
}
