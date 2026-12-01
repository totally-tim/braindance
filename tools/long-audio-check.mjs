#!/usr/bin/env node
import { execFile, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { availableParallelism, loadavg, platform, release } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { readAudioWavHeader } from '../web/audio-source.js';

const exec = promisify(execFile);
const SAMPLE_MS = 250;
const BASELINE_MS = 2000;
const PLAY_MS = 2000;
const TOTAL_BYTES = 2_764_800_044;
const SEEK_SECONDS = 14_392;
const PCM_START = 2_763_264_044;
const PCM_HASH = '5dbdfff8a5ab52d49504528aed773794cd00999b7abf81a2a648e4ee8c379086';
const EOF_HASH = '7925daa845398fffe2f4477dcd0868d176e27e70752584721dcec535df0a5821';
const BROWSER_AGENT = 'BraindanceLongAudioProof';

const args = process.argv.slice(2);
const output = args[1];
if (args.length && (args.length !== 2 || args[0] !== '--out' || !output || output.startsWith('-'))) {
  console.error('Usage: node tools/long-audio-check.mjs [--out DIRECTORY]');
  process.exit(2);
}

const results = [];
function check(ok, label, detail = '') {
  results.push({ ok: Boolean(ok), label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}

async function memoryRead(serverPid, browserCDP, pageCDP) {
  const [{ processInfo }, heap] = await Promise.all([
    browserCDP.send('SystemInfo.getProcessInfo'), pageCDP.send('Runtime.getHeapUsage'),
  ]);
  const renderers = processInfo.filter(({ type }) => type === 'renderer').map(({ id }) => id);
  if (!renderers.length) throw new Error('Chromium reported no renderer processes');
  const pids = [serverPid, ...renderers];
  const { stdout } = await exec('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')]);
  const rss = new Map(stdout.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number)));
  if (pids.some((pid) => !rss.get(pid))) throw new Error(`resident memory unavailable for ${pids.join(', ')}`);
  return {
    nodeRssKiB: rss.get(serverPid),
    rendererRssKiB: renderers.reduce((total, pid) => total + rss.get(pid), 0),
    rendererCount: renderers.length,
    pageJsHeapUsedBytes: heap.usedSize,
    pageBackingStorageBytes: heap.backingStorageSize,
  };
}

async function measure(phases, name, read, operation) {
  const started = performance.now();
  const samples = [];
  const sample = async () => {
    const ms = Math.round(performance.now() - started);
    samples.push({ ms, ...await read() });
  };
  await sample();
  const timer = new AbortController();
  let failure;
  const sampler = (async () => {
    while (!timer.signal.aborted) {
      await delay(SAMPLE_MS, undefined, { signal: timer.signal });
      await sample();
    }
  })().catch((err) => { if (err.name !== 'AbortError') failure = err; });
  try {
    return await operation();
  } finally {
    timer.abort();
    await sampler;
    if (failure) throw failure;
    await sample();
    phases[name] = { windowMs: Math.round(performance.now() - started), samples };
  }
}

function checkWav(bytes, frames, expectedHash, label) {
  const meta = readAudioWavHeader(bytes);
  const hash = createHash('sha256').update(bytes.subarray(meta.dataOffset)).digest('hex');
  check(meta.samplesPerChannel === frames && meta.rate === 48000 && meta.channels === 2 && hash === expectedHash,
    label, `${meta.samplesPerChannel} stereo frames, PCM SHA-256 ${hash}`);
}

async function browserFlow(origin, browser, server, evidence) {
  const page = await browser.newPage({ userAgent: BROWSER_AGENT, viewport: { width: 900, height: 340 } });
  const browserCDP = await browser.newBrowserCDPSession();
  const pageCDP = await page.context().newCDPSession(page);
  const read = () => memoryRead(server.pid, browserCDP, pageCDP);
  const measurePhase = (name, operation) => measure(evidence.memory, name, read, operation);
  const pageErrors = [];
  let mediaRequests = 0;
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (request) => { if (request.url().endsWith('/fixture.wav')) mediaRequests++; });
  await page.goto(origin);
  const audio = page.locator('audio');
  await measurePhase('unloaded', () => delay(BASELINE_MS));
  check(mediaRequests === 0 && await audio.getAttribute('src') === null, 'unloaded page never requested the fixture');

  const duration = await measurePhase('load', async () => {
    await page.getByRole('button', { name: 'Load audio' }).click();
    await page.waitForFunction(() => {
      const element = document.querySelector('audio');
      return Number.isFinite(element.duration) || element.error;
    }, {}, { timeout: 15000 });
    return audio.evaluate((element) => {
      if (element.error) throw new Error(element.error.message);
      return element.duration;
    });
  });
  check(duration === 14400, 'browser reads four-hour duration', `${duration} seconds`);

  const seek = async () => {
    await page.getByRole('button', { name: 'Seek near end' }).click();
    await page.waitForFunction((time) => {
      const element = document.querySelector('audio');
      return !element.seeking && element.readyState >= 3 && Math.abs(element.currentTime - time) < 0.00001;
    }, SEEK_SECONDS, { timeout: 15000 });
    return audio.evaluate((element) => element.currentTime);
  };
  const seeked = await measurePhase('seek', seek);
  check(seeked === SEEK_SECONDS, 'native audio element seeks to 3:59:52', `${seeked} seconds`);

  await measurePhase('play', async () => {
    await audio.evaluate(async (element) => {
      const context = new AudioContext();
      const source = context.createMediaElementSource(element);
      const split = context.createChannelSplitter(2);
      source.connect(context.destination);
      source.connect(split);
      const channels = [0, 1].map((channel) => {
        const analyser = context.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0;
        split.connect(analyser, channel);
        return analyser;
      });
      window.audioProbe = { context, channels };
      await context.resume();
      await element.play();
    });
    await delay(PLAY_MS);
    evidence.playback = await audio.evaluate((element) => {
      const { context, channels } = window.audioProbe;
      const readings = channels.map((analyser) => {
        const time = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(time);
        const rms = Math.sqrt(time.reduce((sum, sample) => sum + sample * sample, 0) / time.length);
        const frequency = new Float32Array(analyser.frequencyBinCount);
        analyser.getFloatFrequencyData(frequency);
        const bin = frequency.reduce((peak, db, index) => db > frequency[peak] ? index : peak, 0);
        return { rms, peakHz: bin * context.sampleRate / analyser.fftSize };
      });
      element.pause();
      return { currentTime: element.currentTime, contextRate: context.sampleRate, channels: readings };
    });
  });
  const { currentTime, channels } = evidence.playback;
  check(currentTime >= SEEK_SECONDS + 1 && currentTime < 14400 && channels.every(({ rms }) => rms > 0.12)
    && Math.abs(channels[0].peakHz - 997) < 20 && Math.abs(channels[1].peakHz - 3001) < 20,
  'browser plays the distinct end tones in both channels', JSON.stringify(evidence.playback));

  await seek();
  const download = await measurePhase('export', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Export 2 s WAV' }).click(),
    ]);
    return { path: await download.path(), name: download.suggestedFilename() };
  });
  const { size } = await stat(download.path);
  check(download.name === 'braindance-excerpt.wav' && size === 384044, 'browser downloads a 384044-byte WAV excerpt');
  if (size === 384044) {
    const bytes = await readFile(download.path);
    checkWav(bytes, 96000, PCM_HASH, 'browser download contains exactly the selected 2 seconds of PCM');
    if (output) await writeFile(join(output, 'brain-excerpt.wav'), bytes);
  }
  if (output) await page.screenshot({ path: join(output, 'brain-long-audio.png') });
  check(pageErrors.length === 0, 'browser reports no script errors', pageErrors.join(', '));
}

async function readResponse(response, expectedBytes) {
  if (response.headers.get('content-length') !== String(expectedBytes)) {
    await response.body?.cancel();
    return Buffer.alloc(0);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function httpContract(origin) {
  const request = (path, options) => fetch(origin + path, { signal: AbortSignal.timeout(10000), ...options });
  const wav = '/fixture.wav';
  const head = await request(wav, { method: 'HEAD' });
  check(head.status === 200 && head.headers.get('accept-ranges') === 'bytes'
    && Number(head.headers.get('content-length')) === TOTAL_BYTES, 'HEAD advertises the full source size and range support');

  const start = PCM_START + 137 * 4;
  const range = await request(wav, { headers: { Range: `bytes=${start}-${start + 15}` } });
  const bytes = await readResponse(range, 16);
  check(range.status === 206 && range.headers.get('content-range') === `bytes ${start}-${start + 15}/${TOTAL_BYTES}`
    && bytes.toString('hex') === '33dd29ef99e0a3e188e4bdd8eee8d2d5', 'closed range beyond 2 GiB returns exact tail samples', `${bytes.length} bytes`);

  const suffix = await request(wav, { headers: { Range: 'bytes=-4' } });
  const tail = await readResponse(suffix, 4);
  check(suffix.status === 206 && suffix.headers.get('content-range') === `bytes ${TOTAL_BYTES - 4}-${TOTAL_BYTES - 1}/${TOTAL_BYTES}`
    && tail.byteLength === 4, 'suffix range includes the final stereo frame');

  for (const value of [`bytes=${TOTAL_BYTES}-`, 'bytes=1-0', 'bytes=0-1,4-5']) {
    const refusal = await request(wav, { headers: { Range: value } });
    await refusal.body?.cancel();
    check(refusal.status === 416 && refusal.headers.get('content-range') === `bytes */${TOTAL_BYTES}`,
      'invalid or unsupported range returns 416', value);
  }
  for (const query of ['', '?start=NaN', '?start=-1', '?start=14400']) {
    const refusal = await request(`/excerpt.wav${query}`);
    await refusal.body?.cancel();
    check(refusal.status === 400, 'export refuses absent or invalid start', query || 'absent');
  }
  const end = await request('/excerpt.wav?start=14399.75');
  const final = await readResponse(end, 48044);
  check(end.status === 200 && final.byteLength === 48044, 'export clamps its length at EOF');
  if (final.byteLength === 48044) checkWav(final, 12000, EOF_HASH, 'EOF export contains the exact final quarter second');
}

async function run() {
  if (output) await mkdir(output, { recursive: true });
  const evidence = {
    host: { platform: platform(), release: release(), node: process.version, coresAvailable: availableParallelism(), initialLoad: loadavg() },
    method: { targetSampleIntervalMs: SAMPLE_MS, baselineHoldMs: BASELINE_MS, playbackHoldMs: PLAY_MS,
      runs: 1, warmupDiscarded: 0, cache: 'Fresh Chromium profile, HTTP no-store, newly generated sparse file, OS page cache left as-is',
      rssScope: 'Node fixture server and sum of Chromium renderer-process RSS. Browser main, GPU and network processes excluded.' },
    memory: {}, io: [], results,
  };
  const server = fork(new URL('./long-audio-prototype.mjs', import.meta.url));
  const exited = once(server, 'exit');
  const ready = once(server, 'message', { signal: AbortSignal.timeout(15000) });
  server.on('message', (event) => { if (event.kind !== 'ready') evidence.io.push(event); });
  let browser;
  try {
    const [fixture] = await Promise.race([
      ready, exited.then(([code, signal]) => { throw new Error(`fixture server exited before ready (${code ?? signal})`); }),
    ]);
    evidence.fixture = fixture;
    check(fixture.size === TOTAL_BYTES && fixture.allocatedBytes < 4 * 1024 ** 2 && fixture.generationBufferBytes <= 192044,
      'fixture exceeds 2 GiB with sparse disk usage and at most one second of PCM buffered during generation',
      `${fixture.size} logical bytes, ${fixture.allocatedBytes} allocated, ${fixture.generationBufferBytes} bytes of generation buffers`);
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    evidence.browser = browser.version();
    await browserFlow(fixture.origin, browser, server, evidence);
    await browser.close();
    await httpContract(fixture.origin);
  } finally {
    await browser?.close();
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
    const [code, signal] = await exited;
    check(code === 0, 'fixture server shuts down cleanly', String(code ?? signal));
  }

  const media = evidence.io.filter((event) => event.kind === 'media' && event.agent === BROWSER_AGENT);
  const read = media.reduce((sum, event) => sum + event.fileBytesRead, 0);
  check(media.some((event) => event.status === 206 && event.requested === 'bytes=0-' && event.fileBytesRead > 0)
    && media.some((event) => event.status === 206 && event.start > 2 ** 31 && event.start <= PCM_START
      && event.start + event.fileBytesRead > PCM_START), 'browser fetches a real 206 range reaching the selected PCM beyond 2 GiB');
  check(media.length > 0 && read > 0 && read < TOTAL_BYTES / 10, 'browser loads, seeks and plays using a fraction of the file', `${read} file bytes read`);
  check(evidence.io.some((event) => event.kind === 'export' && event.start === PCM_START && event.fileBytesRead === 384000 && event.complete),
    'selected export reads only its 384000 PCM bytes from disk');
  evidence.host.finalLoad = loadavg();
  const failed = results.filter((result) => !result.ok).length;
  if (output) await writeFile(join(output, 'brain-long-audio.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify({ browser: evidence.browser, memory: evidence.memory, browserMedia: media }, null, 2));
  console.log(`${results.length} assertions, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

try {
  await run();
} catch (err) {
  console.error(`DID NOT FINISH: ${err.stack}`);
  process.exitCode = 2;
}
