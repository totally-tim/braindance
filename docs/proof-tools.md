# Proof tools

Every tool that proves something: how to run it, what it needs before it will run, what its exit
code means, and the `--mutate` controls it must fail under. `CLAUDE.md` carries the one-line
index of which tool proves what. `docs/instruments.md` carries the method behind the suite.

## Read the count, not the code

Most tools print an assertion count and a failed count, `[tool] N assertions, M failed`, once they
reach their verdict, and that pair is the verdict. Five do not: `determinism-check` prints `PASS`
or `FAIL` alone, `index-check` and `registry-check` print `PASS` or `FAIL (n)` with the failed
count only, `cli-check` prints `N passed, M failed`, and `syntax-check` counts files, not
assertions. A run with zero failed assertions and a non-zero exit is a crash to investigate, not a
catch to record.

`tools/mutation-verdict.mjs` holds the two readings of a tool's run, over one count. `verdictOf`
reads a mutation run: `sweep-all` grades every mutation with it, and CI runs its mutations through
`sweep-all`. `runVerdictOf` reads a run with nothing mutated, and `suite` reads every tool with it:
**FAIL** and **PASS** are a finished run with and without a failed assertion, none failed on exit 1
is **READ THE LOG**, a crash or a printed miss rather than a pass, and **DID NOT RUN** is as below.
A mutation run is **CAUGHT** when the tool printed its count line, exited 0 or 1, and at least one
assertion failed; **NOT CAUGHT** when it finished with none failed, or printed `NOT CAUGHT` because
a required row stayed green; and **DID NOT RUN** otherwise: no count line, exit 2, or killed. A
`FAIL` row printed on the way to a crash is not a catch, so a tool that crashes after its rows
fired exits 2 or dies without its count line, never with the crash counted as an assertion. For
the tools with no count line both readings read what they print once they finish instead:
`cli-check`'s tally, the unit tests' `tests` and `fail` summary, and a verdict line alone, whose
total is the tool's `PASS` and `FAIL` rows. A row never decides a verdict.

The tools disagree about what a caught mutation exits. Four exit **0** on a catch and 1 on a miss
— `registry-check`, `vendor-check`, `registration-check` and `release-gate-check` — so anything
gating on "non-zero means caught" reads a genuine miss by these four as a catch. Fourteen exit 1 on
a catch *and* 1 on a miss, so the code carries no information and only the printed sentence
separates them. Seven carry no miss branch at all and exit on the failure count, so a mutation they
fail to catch exits 0 and reads as a clean pass.

Per tool, read from the source:

| tool | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `determinism-check` | pass | a failed assertion | not used |
| `index-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: no 2 GiB fixture, a stale anchor, a crash |
| `registry-check` | pass, or a **catch** | a failed assertion, or a miss | `DID NOT RUN`: a stale anchor, a crash, no browser, a `--before-url` that is `--url` |
| `timeline-check` | pass, or a missed mutation | a failed assertion, or a stale anchor | `DID NOT RUN`: a take under 12s |
| `preview-check` | pass, or a **catch** | a failed assertion, or a miss | `DID NOT RUN`: a crash, or an unknown `--mutate` name |
| `keyframe-check` | pass, or a missed mutation | a failed assertion, or a stale anchor | `DID NOT RUN`: a take under 24s, or the page stopped answering |
| `export-check` | pass, or a missed mutation | a failed assertion, a stale anchor, or a crash (it has no crash handler) | `DID NOT RUN`: a mutation the page never requested, a `--before-url` that is `--url` or cannot be compared |
| `audio-check` | pass | a failed assertion, a catch, or a miss | `DID NOT FINISH`: 8196 held, no ffmpeg, a stale anchor, a crash |
| `editor-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: a take under 32s, a stale anchor |
| `library-check` | pass, or a missed mutation | a failed assertion, or a stale anchor | `PASS WITH CLAIMS UNPROVEN`, a held port, or `DID NOT RUN`: a crash |
| `boot-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: 8391 held, a crash |
| `monitor-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: 8341 held, a crash |
| `sensor-view-check` | pass | a failed assertion, a catch, or a miss | `UNTESTED`: no sensor hello; `DID NOT RUN`: a stale anchor, no browser |
| `level-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: 8377 held, no GPU browser |
| `vcam-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`, or section 6 unproven without an IPv4 |
| `guard-check` | pass | a failed assertion, a catch, or a miss | `PASS, with claims untested here`: no non-internal IPv4; `DID NOT RUN`: a crash |
| `desktop-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: 8480 held, no Electron binary, no Playwright, a crash |
| `jobs-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: a port held, a crash |
| `effect-check` | pass | a failed assertion, a catch, or a miss | `UNTESTED`, or `DID NOT RUN` |
| `effect-conformance-check` | pass | a failed assertion, a catch, or a miss | `UNTESTED`, or `DID NOT RUN` |
| `module-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: a stale anchor |
| `syntax-check` | pass, or a missed mutation | a failed assertion | `DID NOT RUN`: a stale anchor |
| `cpp-check` | pass, or a missed mutation | a failed assertion | `DID NOT RUN`: a stale anchor, no compiler or headers |
| `grabber-stdin-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: a stale anchor, no compiler or TurboJPEG, a grabber that will not build |
| `decoder-check` | pass, or a missed mutation | a failed assertion, a catch, or a probe that will not build or run | `DID NOT RUN`: no compiler, no built library or grabber, a stale anchor, a failed rebuild, or a mutated rebuild that changed nothing |
| `grabber-args-check` | pass | a failed assertion, a catch, or a miss | `DID NOT RUN`: no `vendor/prefix`, build-native failed, a mutation the binary did not change, a stale anchor |
| `vendor-check` | pass, or a **catch** | a failed assertion, a miss, or a stale anchor | `PASS on the source, with the artifact untested` |
| `registration-check` | pass, or a **catch** | a failed assertion, or a miss | a build or tooling failure |
| `release-gate-check` | pass, or a **catch** | a failed assertion, or a miss | `DID NOT RUN`: no registry |

A *catch* is a mutation the tool reddened and a *miss* is its `NOT CAUGHT` line. No tool uses a
code above 2.

## How a mutation is delivered

A mutation is a piece of source text. Each entry names a file and a `from`/`to` pair that has to
match exactly once (`vendor-check` checks presence only, so a duplicated anchor there edits the
first occurrence), and an anchor that no longer matches stops the run before it asserts
anything. Most tools report that as `DID NOT RUN` and exit 2. Six of them throw instead, so a
stale anchor there exits 1 as an uncaught crash with nothing asserted: `timeline-check`,
`keyframe-check`, `export-check`, `library-check`, `vendor-check` and `registry-check`, the last
of which turns the throw back into an exit 2 through its own crash handler.

Every tool answers a name it does not declare by listing the whole set it does, so
`node tools/registry-check.mjs --mutate __enumerate__` prints
`unknown mutation __enumerate__ - have …` and exits without running. The tools that check their
fixture, server or browser first (`timeline-check`, `keyframe-check`, `export-check`,
`sensor-view-check`, `editor-check`) need those in place before they reach the name.
`tools/sweep-all.mjs` reads its inventory out of exactly that line, in any of its three shapes:
`- have …`, `; have: …` and `this tool knows …`.

A mutated run prints the expected failure row when its entry carries a `fails:` field.
For other entries, read the catch from the assertions that fired.

Four tables are too large to reproduce here — `editor-check` declares 209, `library-check` 187,
`registry-check` 60 and `effect-check` 42. Their sections give the count and the enumerate
command prints the names.

## Shortened product timers

A row that waits for a product timer runs the real code with that timer shortened, instead of
waiting out the shipped delay. Each such timer reads its value through `testTimer` in
`web/test-timers.js`, which returns the shipped value unless a run plants a substitute. A Node
process reads the substitutes as JSON from the `BRAINDANCE_TEST_TIMERS` environment variable, and a
page reads the same JSON from its `test-timers` query parameter. A normal launch sets neither. A
planted name that no timer answers to is refused, a substitute must have the shape of the shipped
value, and the process logs one `[timers]` line for each substitute it takes.
`test/test-timers.test.mjs` walks every `testTimer` call site and holds each one at its shipped
value when nothing is planted; `cli-check` and `library-check` each read that a launch planting
nothing logs no `[timers]` line. The unit tests named below hold the timing rule at its shipped
value with a fake clock. A timer with no unit test is held by the tool's row at the shortened
value and by the mutation that row must fail under.

| timer | shipped | site | shortened by | shipped rule held by |
| --- | --- | --- | --- | --- |
| `record-poll` | 5000 ms | `web/record-poll.js` | `library-check`, the library pages that follow the recorder | `test/record-poll.test.mjs` |
| `listing-timeout` | 15000 ms | `web/library.js` | `library-check`, the same pages | no unit test: the constant lives in a page module that needs a DOM |
| `linger` | 6000 ms | `server/on-demand.js` | `vcam-check`, sections 1 and 7 | `test/on-demand.test.mjs` |
| `idle-tick` | 5000 ms | `server/idle.js` | `cli-check`, every server after the first | `test/idle-deadline.test.mjs` |
| `restart-delays` | 1000, 2000, 4000, 8000 ms | `server/backoff.js` | `cli-check`, the same servers | `test/backoff.test.mjs` |
| `absent-delay` | 30000 ms | `server/backoff.js` | `cli-check`, the same servers | `test/backoff.test.mjs` |
| `standby-grace` | 15000 ms | `server/index.js` | `cli-check`, the same servers | no unit test: the grace lives inside `startLive` |
| `renderer-idle` | 30000 ms | `web/previews.js` | `preview-check`, its last row | no unit test: the release lives inside `createPreviews` |
| `store-read-gap` | 2500 ms | `tools/render-worker.mjs` | `jobs-check`, the blip and outage workers | no unit test: the gap lives inside the worker script |

## Comparing against another build

`export-check` and `registry-check` take `--before-url`, a server running another build, and
render their arms through both builds on one GPU, one pinned camera and one take. A change that
claims to leave the picture alone points it at the commit before itself. Stand that build up from
a clean extract of the revision, on a free port:

```
git archive <rev> | tar -x -C /tmp/rev
cp -R node_modules /tmp/rev/ && mkdir /tmp/rev/captures && cp captures/sample.knct /tmp/rev/captures/
(cd /tmp/rev && node server/index.js --port 8081 --grabber "$(which node) tools/fake-grabber.mjs")
node tools/export-check.mjs --url http://localhost:8080 --before-url http://localhost:8081
```

Both tools exit 2 when `--before-url` is `--url`. `export-check` also exits 2 when the two servers
hold the take under different hashes, or when the other build publishes no `setOutputSize`, which
it does from `d9b5d9e` on. `registry-check` names each reading by its registry name, so a build
from before the dotted names fails those rows and names what it lacks.

## The sweep

```
node tools/sweep-all.mjs --tools syntax,module --jobs 4
node tools/sweep-all.mjs                      # the five browser tools, one at a time
```

`sweep-all` runs every mutation each named tool declares and grades each run with
`mutation-verdict.mjs`. A run that did not run is tried three times in all. It writes one log per
run and `SUMMARY.txt` under `--out` (default `.sweep-all/`), and exits 0 only when every mutation
was caught. With no `--tools` it sweeps `library`, `timeline`, `keyframe`, `export` and `preview`,
which take hours and a GPU browser; all but `library` need a server at `SWEEP_URL` (default
`http://localhost:8080`), and `timeline` and `keyframe` get the take `SWEEP_TAKE` names (default
`fixture-1g`).

`--jobs` above 1 runs mutations side by side, and the sweep refuses it unless every named tool is
one of `syntax`, `module`, `cpp`, `hd-encoder`, `grabber-stdin` and `release-gate`: those apply a
mutation in memory or in a private temp copy and bind no port. Every other tool stages its mutation where a second
run would read it.

## `suite`

Every tool that needs no sensor and no native build, once each, with one verdict line per tool.

```
node tools/suite.mjs
node tools/suite.mjs --port 8431 --logs /tmp/suite-logs
```

| needs | |
| --- | --- |
| ports | every port the tools below bind, and 8431 (`--port`) for the server it starts |
| fixtures | none: it builds the ones that are missing |
| browser | a GPU browser |
| binaries | a C++ compiler and turbojpeg's headers, ffmpeg and ffprobe, and the npm registry |

It builds the missing fixtures first, each with the tool that makes it: `captures/sample.knct`,
`fixture-1g` (8 loops), `fixture-large` (18 loops, past 2 GiB, for `index-check`) and
`fixture-2x` (2 loops), which makes the four openable takes `editor-check` needs. Then three
stages:

1. `syntax-check`, `module-check`, `cpp-check`, the unit tests, `release-gate-check` and
   `vendor-check`, side by side.
2. The ten tools that start their own servers on ports no other tool binds — `guard`, `boot`,
   `monitor`, `level`, `vcam`, `cli`, `jobs`, `effect`, `audio` and `library` — all at once.
3. A server of its own on `--port`, with the fake grabber and its stores in a temporary
   directory, and against it, one after another, `registry`, `timeline`, `keyframe`, `export`,
   `editor`, `preview`, `effect-conformance`, `determinism`, `sensor-view` and `index`. The tools
   that need a long take get `fixture-1g`. The server is stopped at the end.

Each line carries the verdict, failed/total assertions and seconds, and for a run that did not
finish, the reason. A tool whose port already answers is not started, and its line names the port.
Each tool's whole output is kept in the log directory, `--logs` or a new one under the system
temporary directory, which the first and the last line name.

Every run is read by `runVerdictOf` in `tools/mutation-verdict.mjs`: PASS, FAIL, READ THE LOG for
none failed on exit 1, or DID NOT RUN. `determinism-check` prints no rows, so its total reads `?`.
`vendor-check`'s exit 2 with `PASS on the source, with the artifact untested here` is its full
answer on a machine with no `vendor/prefix`, as CI takes it, so it reads as a finished run and its
line says so. Every other exit 2 is DID NOT RUN, `sensor-view-check`'s without a sensor among
them. The suite exits 0 when every tool passed, 1 when any failed or read READ THE LOG, and 2 when
the rest passed and any did not run. The known reds each tool's section names come through as
they are.

Stage 2 lasts as long as `library-check`, and `editor-check` and `preview-check` are most of stage
3.

It leaves out `hd-encoder-check` and `grabber-stdin-check`, which compile native code, `decoder-check`,
`grabber-args-check` and `registration-check`, which need a built library or a corpus, `desktop-check`, which opens Electron
windows on the display, and `sweep-all`, which runs mutations. A `*-check.mjs` it
neither runs nor leaves out by name comes back DID NOT RUN, so a new tool is placed in a stage or
named as left out.

Stage 2 puts ten tools and their browsers on the machine at once. Two suites, or a suite beside
one of its own tools, collide on the fixed ports, so run one at a time.

## `determinism-check`

The same program time produces the same image.

```
node tools/determinism-check.mjs
node tools/determinism-check.mjs --clock --before HEAD~1
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| fixture | a capture; `--capture` names it |
| browser | a GPU browser |

Each page's live socket is accepted and never connected upstream, so no sensor hello and no output
state from the server reaches a pinned run, and the verdict requires both pages to hold the page's
own default focal of 366 and every value of the applied look. Connected, the hello lands whenever
the grabber answers, and a server in standby wakes on the first page after its run is pinned.

`--frames`, `--stride` and `--substeps` size the run; `--headed` shows it. `--clock` is the
before-half and reads `uniforms.time` off an untouched `git show <rev>` page, so it refuses a rev
whose `web/main.js` already contains the transport. This tool declares no mutations.

## `index-check`

The sidecar index, the content hash and the HTTP frame API.

```
node tools/index-check.mjs --url http://localhost:8080
node tools/index-check.mjs --stage
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080`; `--stage` spawns its own on 8251 |
| fixture | `--fixtures`, three captures by default; the last must be past 2 GiB or it refuses and names the byte count |
| binaries | none |

A mutation edits the server's own copy of `server/capture.js`, so a mutated run cannot borrow the
server at `--url` and implies `--stage`. `--stage` without a mutation is the way to re-run the
baseline in the conditions a mutated run failed in.

- **`frame-read-is-a-whole-file-read`** — `Capture.readAt` reads the file whole and slices, the
  hazard `server/capture.js` opens by naming: a whole-file read cannot reach past 2 GiB.
- **`frame-offsets-truncated-to-32-bits`** — the frame at `offset % 2**31` served with a 200, so
  only the row's own byte comparison can redden.

## `registry-check`

One registry drives the renderer, the panel is a view on it, every look term reaches the pixels,
and each reading answers its own terms and draws what a planted room says it draws.

```
node tools/registry-check.mjs --url http://localhost:8080
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| fixture | a capture |
| browser | a GPU browser |

The boot-state rows compare this build's boot against the commit before the registry, which
`--before` overrides and a content marker finds otherwise. What they hold that no row inside the
build holds is that the pre-registry defaults, the fog colour and the 1080/600 point-size rebase
have not moved. `--before-url` adds the comparison in [Comparing against another build](#comparing-against-another-build):
each reading at 1.0, and the raster at 0.35 over blackwall, against the other build's frames,
within 64 bytes of 921,600 and a single step.

The wiring rows raise every look term the registry declares under each reading alone. A term
declared under a reading's master has to move that reading and no other, and the terms no reading
owns that move some readings and not others are printed. The planted rows draw sparse points,
one every 24 texels, off-centre and through an off-centre eye, and read each point at the pixel
the mirrored unprojection puts it on against the colour the reading's own formula gives it.

60 controls, one per look term or per rule about how a term reaches the pixels.
`node tools/registry-check.mjs --mutate __enumerate__` prints the names. Read the fired rows and
not the total.

The last section renders every shipped preset on contexts that render less than this machine.
Each arm is a browser context whose init script changes WebGL before the page runs, and every
arm also counts each draw and clear that lands in a framebuffer that cannot complete.

| arm | what it changes | presets |
| --- | --- | --- |
| a 2048 texture cap | `MAX_TEXTURE_SIZE` and `MAX_RENDERBUFFER_SIZE` read 2048 and a larger allocation is dropped, at a device pixel ratio of 2 on a 1400x800 viewport | all twelve |
| neither colour-buffer extension | hides `EXT_color_buffer_float` and `EXT_color_buffer_half_float` | all twelve |
| no `EXT_color_buffer_float` | hides that one | Blackwall and Ghost |
| no `EXT_color_buffer_half_float` | hides that one, which is Firefox's own list | Blackwall and Ghost |

The cap arm is Firefox's `privacy.resistFingerprinting`, which LibreWolf turns on by default. It
also opens `/program` set to 3840x2160 and asks that Blackwall draws there inside the cap. The
section's five controls, each with the rows it reddened:

- **`targets-ignore-the-size-cap`** — `resize` stops capping the pixel ratio. Ten rows of the cap
  arm: its buffer row, its eight composer presets, which draw black, and its incomplete-framebuffer
  row. The four direct presets stay lit, which is the reporter's picture.
- **`program-out-ignores-the-size-cap`** — `/program` draws at its setting whatever the limit.
  The cap arm's `/program` row alone.
- **`chain-assumes-half-float`** — the chain takes half-float without asking. Eleven rows of the
  no-extension arm: its decision row, its eight composer presets, its incomplete-framebuffer row,
  and its warning row, which loses the 8-bit clause.
- **`memory-assumes-half-float`** — the surface memory falls back to half-float on the float
  extension's name alone. Seven rows of the no-extension arm: its decision row, its
  incomplete-framebuffer row, its warning row, which loses the ghost-and-wake clause, and the four
  direct presets, which draw no point, because a memory that never completes reads as age zero.
- **`types-read-from-extension-names`** — the decision reads extension names in place of
  framebuffers. Two rows of the Firefox-shaped arm: its decision row, which reads 8-bit for a chain
  that renders half-float, and its warning row.

On a `make-sample` fixture a clean tree passes.

## `timeline-check`

A seek lands where playback would have, and an arbitrary output rate interpolates the capture
instead of repeating it.

```
node tools/timeline-check.mjs --url http://localhost:8080 --take fixture-1g
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| take | `--take`, at least 12s, or it exits 2 naming the shortfall |
| browser | a GPU browser |

Section 7 is 71 of the assertions and runs five clips over two takes, four of them overlapping at
6.5s. About one run in three dies with `Resulting promise was garbage collected` and zero failed
assertions. That run did not run; re-run it, and read nothing off its count.

- **`warm-reads-the-selection`** — every clip warms on the selected clip's persistence instead of
  its own. Section 8b is the catch.
- **`cache-is-a-constant`** — a take's cache back to one constant however many clips share it,
  capping a four-clip pre-roll at 41 of the 60 frames it computed.
- **`cache-keeps-absent-demand`** — a take outside the current plan keeps the demand and decoded
  frames of the last plan that named it.
- **`prefetch-ignores-shared-take-demand`** — prefetch keeps the full output horizon when eight
  clips overflow their shared take cache.
- **`preroll-constant`** — the pre-roll stops being a function of anything.
- **`preroll-none`** — nothing is rendered ahead of the target.
- **`preroll-ignores-warming`** — a seek inside a later clip's warm window rebuilds none of the
  warm history already elapsed.
- **`rate-ignored`** — a clip's speed stops scaling its local time into source time.
- **`duplicate-frames`** — the interpolation weight is rounded to 0 or 1, so an output rate
  repeats a capture frame instead of blending two.
- **`draft-keeps-accumulators`** — a draft stops bypassing the accumulators and inherits its
  history.
- **`draft-always-resets`** — no draft is ever standing, so every draft clears them.
- **`no-reset`** — the accumulators are not cleared before a pre-roll.
- **`mosh-no-history`** — the mosh pass stops reading the frame it drew last.
- **`mosh-never-refreshes`** — the refresh never fires, so the memory has no ceiling and the
  pre-roll decodes from a frame that was never a keyframe.
- **`mosh-preroll-zero`** — the mosh contributes nothing to the pre-roll.
- **`age-clamp-low`** — the surface memory's age ceiling drops from 6.0s to 4.0s and stops being
  checked against the longest life the look asks for.
- **`no-repaint`** — the registry stops announcing its writes, so a slider moved at a parked
  playhead changes nothing.
- **`reading-write-skips-repaint`** — selecting a reading that writes no parameter leaves the
  previous one on screen.
- **`rain-accumulates`** — the rain integrated frame to frame, so a seek lands where playback
  never would. Its section raises the rain itself, because every other arm renders it inert.
- **`rain-phase-unread`** — the same clock written correctly and read by nothing; the control for
  the guard rather than for the claim.
- **`warm-skipped`** — a clip is shown the instant it starts, with whatever its ping-pong pair
  last drew still in it.
- **`warm-without-reset`** — a clip warms and is shown without ever being put back to nothing.
- **`look-broadcast`** — every clip is written the first clip's look.
- **`clip-look-reads-selection`** — a clip value is read off the selected clip rather than the
  clip being asked about.
- **`draw-order-by-array`** — draw order comes off the array instead of the clip ids, so a
  document composites differently depending on how its clips are listed.
- **`take-not-shared`** — every clip opens its own copy of its take, so two clips of one take
  carry two indexes and two caches.
- **`seek-stands-down`** — a seek overtaken twice answers null and leaves the playhead where it
  was. Section 1e's landing rows are the catch.
- **`stand-down-counts-as-landed`** — the same stand-down, with any answer counted as a landing,
  so `settled()` calls it idle. Section 1e's agreement rows are the catch.
- **`settled-ignores-owed`** — `settled()` stops asking whether the last seek landed, and calls a
  seek that rejected idle.

## `preview-check`

```
node tools/preview-check.mjs --url http://localhost:8080 --take fixture-1g
```

Needs `--url`, a GPU browser, and a take with at least nine seconds of
footage. It uses an isolated browser profile and leaves its screenshot and assertion report in
a temporary directory printed at exit. It drives the preview settings in View and the Play button, compares
every RGB byte against an accurate live render, checks the preview's visible position and its
removal on pause and resize, then checks cache boundaries, invalidation, animated keys,
free-camera views, reload persistence, overlapping clips, and storage failures. The top-down
inset must match the live pixels for either selected clip. Other rows drive cross-tab eviction
and clear, corrupt-frame repair, error containment, source prefetch before a cache boundary,
and preserved-page lifecycle events. The last row reloads the editor with the renderer's idle
release shortened, renders one frame, and waits for the hidden renderer to go; every row before it
runs at the shipped release.
The pixel comparisons use a 1000 by 700 browser viewport at device scale 1; their source is
whichever take `--take` names. The overlap/feedback row uses the timeline tool's 2/255
tolerance and repeats the sequential-versus-seek comparison on the live renderer beside it;
the other cached-image rows require exact equality. These establish correctness, not a sensor
performance claim.

Add `--http-origin` to run the editor at `http://preview.local` through a browser-only resolver
mapping to the host at `--url`. This is a real non-secure browser origin using the same server;
the tool asserts that Web Crypto is absent. It does not open a LAN listener or test a physical
network link.

The timeline, editor, export, and boot tools turn idle rendering off in their isolated browser
profiles. Their foreground checks must not compete with a second renderer; `preview-check`
drives that renderer and its idle preference explicitly.

The coverage rows compare the visible band against ruler ticks and the playhead while zooming
and panning. They remove stored frames to expose a gap, check the readiness the status line
reports against the playback range, and scrub through the band. The preview controls must belong to View, with no popup on the timeline.
A parked timeline is watched through a `MutationObserver` on the band for one second and must
rebuild nothing. The storage key must be a 64-character digest. A pointer moved across the
page for 3.5 seconds must not postpone idle rendering. The decode-stall row slows
`createImageBitmap` to 150 ms and plays a cached range: playback must hold for the decode,
counting `stalls`, with no live seek and no `resumes`. The quota row also reads the editor's
status line for the failure.

Its controls are `--mutate cache-never-displays`, `--mutate edits-keep-old-previews`,
`--mutate preview-skips-history`, `--mutate preview-ignores-free-camera`,
`--mutate first-frame-is-skipped`, `--mutate late-decode-survives-camera-change`,
`--mutate live-resume-skips-history`, `--mutate hidden-preview-stays-visible`,
`--mutate preview-is-misplaced`, `--mutate preview-plan-is-empty`,
`--mutate cache-boundary-stays-cold`, `--mutate corrupt-frame-stops-idle`,
`--mutate clear-allows-stale-render`, `--mutate preview-error-stops-loop`,
`--mutate manual-render-skips-settle`, `--mutate camera-drag-rebuilds-identity`, and
`--mutate storage-changes-stay-local`, `--mutate stale-storage-error-survives`, and
`--mutate clear-keeps-frame-blobs`, `--mutate coverage-uses-whole-clip`,
`--mutate coverage-hides-gaps`, `--mutate coverage-stays-in-overview`,
`--mutate late-decode-forces-live-seek`, `--mutate parked-coverage-repaints`,
`--mutate hover-counts-as-interaction`, `--mutate identity-stays-plain`,
`--mutate preview-error-stays-in-menu`, and `--mutate renderer-never-idles`.
Each intercepts the changed module in both browser contexts and must fail its declared assertion.
A mutation exits zero only when that assertion
fails and the browser loaded the changed module. The ordinary run exits zero only with no
failed assertions. Run one GPU proof at a time and keep served code unchanged during it.

## `keyframe-check`

The three interpolation kinds are the curves the design names, evaluation writes them through the
registry, and undo restores the document and never the view.

```
node tools/keyframe-check.mjs --url http://localhost:8080 --take fixture-1g
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| take | `--take`, at least 24s, or it exits 2 naming the shortfall |
| browser | a GPU browser |

It runs its cheapest claim first on a 60-second budget and stops the run if that fails: an
evaluator that announces its writes schedules a seek per frame, so the page never answers and
every later section reads as a timeout.

- **`rate-anchor-skips-clip-start`** — the speed gesture anchors on the source second without
  subtracting the clip start.
- **`rate-landing-skips-clip-start`** — the same conversion run back, so the landing is a clip
  second read as a project one.
- **`ease-ignored`** — ease handles stop bending the timing and every scalar segment is a lerp.
- **`step-lerps`** — a step track interpolates, which is the one thing a boolean cannot do.
- **`pose-linear`** — the camera corners on straight lines between its keys.
- **`pose-ignores-ease`** — the camera ignores its handles; separable from `pose-linear` because
  it aims at the remap alone.
- **`source-start-ignored`** — the in-point drops out of the mapping, so a trimmed clip reads the
  take from its head.
- **`clip-keys-on-the-program-clock`** — everything a clip owns is read and written at program
  time rather than on the clip's own clock.
- **`every-key-on-the-clip-clock`** — the same boundary from the other side, with scope unasked.
- **`placement-rotation-lerped`** — the rotation between two keys is lerped and normalised rather
  than slerped, which reaches every rotation this build interpolates.
- **`evaluator-repaints`** — the evaluator's writes are no longer wrapped in `withoutRepaint`, so
  every evaluated frame asks for a repaint.
- **`undo-includes-view`** — undo restores the view as well as the document.
- **`undo-on-input`** — undo pushes per input event instead of per interaction, so one drag is
  two hundred entries.
- **`seek-plans-once`** — a seek plans its span once and never looks again.
- **`preroll-reads-uniforms`** — the pre-roll reads the uniforms, which hold the look where the
  playhead was parked.
- **`trails-damp-at-target`** — the trails half of the same fault, back to a closed form that
  holds only while damp is constant.
- **`pose-no-slerp`** — orientation holds the earlier key. Every quaternion stays a unit
  quaternion and every key is hit, so identity rotations hide it.
- **`chrome-in-frame`** — the furniture goes back inside the frame.

Pass `--camera-moves` to run only the Camera move journey. Use a fresh synthetic take of at
least eight seconds and put screenshots outside the checkout:

```
node tools/keyframe-check.mjs --url http://localhost:8080 --take sample --camera-moves --shots /tmp/camera-move-shots
```

The journey replays and cancels a draft, then applies Slow push, Sideways reveal and Arc.
It checks the replacement count, outside keys, the export range, editing a generated key
in the Camera lane and one-step undo. It compares each move with a still camera and with
the other moves at the same source frame.

The review cases hold a deliverable response and its range seek separately, then hold the
Add clips batch through its final seek. With a second openable take, they also hold its
footage response after the picker closes. The cases sample each move at 24 fps through Apply
and reopen, compare the rendered frames leading into an opening cut, and check custom
easing, a folding join, and one-frame, two-frame and quarter-second ranges. Resizing
redraws a stopped draft at the same frame and pose beyond the export range, including
when the viewport changes and the fitted buffer keeps its size.

At an opening cut, the incoming key stays and the generated start replaces the outgoing
key. At a closing cut, both keys are replaced and the generated end inherits the outgoing
handle. Outside keys keep their poses and handles. A neighboring key can pull a boundary
tangent, so the first or last internal output frame gets an ordinary camera key sampled
from the move alone. Interpolation near a join can change even when neighboring keys keep
their poses. A higher output frame rate can expose times between a boundary and its guard key.

Add `--mutate camera-move-apply-skips-keys` to drop the Apply write in the browser context.
Slow push then fails the key replacement, undo depth and same-frame picture rows.

## `export-check`

The look is resolution-relative, an exported frame is the frame the editor showed, no wall clock
reaches the render, and the file ffmpeg produced is the one that was asked for.

```
node tools/export-check.mjs --url http://localhost:8080
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| fixture | a capture; `--take` names it |
| browser | a GPU browser |
| binaries | ffmpeg and ffprobe, resolved through PATH; `--ffmpeg` and `--ffprobe` override |

Section 9 drives refused edits on purpose and its refusals are DOM-only, so it needs no render.
`--before-url` renders every resolution arm and both aspect arms through another build as well;
see [Comparing against another build](#comparing-against-another-build).

Two rows hold the resolution rows to account. The control renders `points` and `nobloom` at
1920x1200 with the point size held in framebuffer pixels, and has to fail the same comparison by
five times its tolerance. The aspect row renders one off-centre pose at 1920x1080 and at
1440x1080 and requires the narrow frame to be the wide frame's centre columns, which holds only
while every screen-space size follows the height. Section 3 draws the registry's default look
through its own pose, off the sensor's axis, because the near plane can reveal only what a
viewpoint the sensor did not have sees behind it.

Section 10 spoofs a 2048-pixel target limit on one page and asks for an export either side of it;
each request names an empty frame range, so nothing is encoded whether the door holds or not.

The lens rows compare the center half of a 50-degree frame with a full 26.25-degree frame
reduced by two, both rendered at 1728x1080 at program time 4s. Bloom, trails and vignette are off.
They require a different image without the crop and modeled sprite sizes clear of the clamps.

| row | look | coarse mean limit, out of 255 | luminance ratio tolerance |
| --- | --- | --- | --- |
| `lens-points` | depth-writing points, `pointSize` 24 | 3 | 0.01 |
| `lens-splat` | additive points, `pointSize` 40 | 6 | 0.01 |
| `lens-glyph` | depth-writing points, `pointSize` 64, glyph 0.25, cell 0.12 m | 6 | 0.01 |

The glyph arm requires every modeled sprite above the 16-pixel legibility band. `splat-large`
checks resolution scaling with additive points at `pointSize` 60, exposure 0.25 and a 50-degree
camera, requiring the smallest sprite above the 10.8-reference-pixel normalization threshold.
`docs/performance.md` carries the lens and mutation measurements.

- **`edits-during-an-export-are-not-refused`** — the guard removed at its source, so every door
  lets a write through while a render is reading the document.
- **`the-progress-bar-is-never-painted`** — the bar and the chip stop following the render they
  report, while the reading behind them stays correct.
- **`prores-writes-h264`** — the container is kept and the stream swapped.
- **`pngseq-writes-one-file`** — the sequence stops being a directory.
- **`pointsize-absolute`** — the dominant screen-space term goes back to framebuffer pixels.
- **`lens-absolute`** — ordinary points stop following the lens; fails `lens-points` and `lens-splat`.
- **`glyph-base-lens-absolute`** — the glyph branch's base stops following the lens; fails `lens-glyph`.
- **`vsize-lensed`** — additive normalization includes lens magnification; fails `lens-splat`.
- **`vsize-framebuffer`** — the additive normalisation reads the drawn size, so the look sums four
  times too bright at twice the resolution.
- **`grade-absolute`** — grain and scanlines go back to framebuffer pixels.
- **`mosh-buffer-sized`** — the smear's reach and column width go back to framebuffer pixels.
- **`bloom-buffer-sized`** — the glow's chain follows the buffer, so its halo halves in width
  every time the buffer doubles.
- **`bloom-reference-1080`** — the chain frozen against 1080 rather than the height the look was
  graded at. Nothing here catches it; `test/bloom-chain.test.mjs` holds the arithmetic.
- **`export-ignores-missing-effects`** — the door stops refusing, so a clip renders without the
  effect it asked for.
- **`suppress-is-global`** — the door answers a per-effect question globally, so the second
  missing effect passes on a decision about the first.
- **`deliverable-forgets-suppressed`** — the record loses the note that a layer was skipped.
- **`export-button-drops-the-suppression`** — the click handler stops handing the door what the
  badge holds, so a suppressed effect is still refused.
- **`suppression-outlives-its-document`** — a suppression made about one clip is carried into the
  next document opened.
- **`rgbsplit-absolute`** — only the split reverts, so the other two terms cannot carry the claim.
- **`region-in-metres`** — the region's falloff stops being metres and becomes reference pixels.
- **`crop-in-pixels`** — the lateral crop planes stop being metres in the room and become a
  fraction of the frame.
- **`cropoutside-reaches-the-export`** — the faint pass answers to the button alone, so a crop box
  left on puts the cut points into the file.
- **`faint-survives-at-zero`** — a point outside the box survives to the fragment stage and goes
  on writing depth.
- **`grain-continuous`** — the grain's hash loses its `floor`, so the noise is continuous instead
  of one value per reference pixel.
- **`intrinsics-defaults`** — the take renders on the boot intrinsics again.
- **`export-wall-clock`** — a wall clock reaches the export's playhead, sub-frame, because the
  point is that any clock in the seam is enough.
- **`export-second-look`** — the export renders through a look of its own that nearly agrees.
- **`export-repeats-frame`** — one frame of the export is the frame before it, with the count
  still right and the file still playing.
- **`export-wrong-rate`** — the browser tells the encoder a rate it is not stepping at.
- **`export-flipped`** — the frames leave the browser upside down, which every metadata probe
  reports as correct.
- **`export-ignores-size`** — the output size stops reaching the renderer, so an unfamiliar size
  delivers the preview's buffer.
- **`scale-by-width`** — the reference becomes buffer width over 1728 rather than height over
  1080, and every term follows it.
- **`export-fail-unlinks-output`** — the failure path reaches back to an output it did not write.
- **`export-ignores-the-size-cap`** — the size door is taken out, so an export larger than the
  context's target limit starts. Fails section 10's first row alone.
- **`export-range-is-not-held`** — a range asked for by `in` and `out` is put on the grid as asked,
  so one outside the open range starts where the transport's first seek does not land. Fails
  section 11's overlap and apart rows.
- **`export-ends-on-the-nearest-frame`** — the out point rounds to its nearest frame, which the
  transport refuses to step to when it lies past the out point. Fails section 11's off-grid row
  alone.

On a `make-sample` fixture a clean tree passes. The resolution arms draw at `pointSize` 36: that
fixture's back wall faces the camera at one depth, so its sensor lattice lands 1.17px apart at
960x600, and narrower sprites alias it into a beat that 1920x1200 resolves. The grain row compares
1728x1080 with 3456x2160, because a grain cell is one reference pixel and 960x600 cannot hold it.
A red in section 4 alone is inherited state: clear the server's working project and re-run.

## `audio-check`

An imported song drives one effect parameter on top of its base value, and the exported file
carries the song's own samples at the program position the export starts at.

```
node tools/audio-check.mjs
node tools/audio-check.mjs --queue
```

| needs | |
| --- | --- |
| port | 8196 free; `--port` moves it |
| fixture | none: a 120-frame `make-sample` take and two generated tones; `--source` and `--audio` substitute a capture and a song |
| browser | a GPU browser |
| binaries | ffmpeg, resolved as the server resolves it |

It stages `web/`, `server/` and both builtin roots in a temporary directory, runs its own server
there, and deletes the tree on the way out, so no store resolves into the checkout. Its main tone
is quiet for two seconds and loud after. It drives the real file chooser, the destination list,
every conditioning control, depth, placement, undo, reload, a missing asset, a clip deleted under a
pending audio edit, a reset pressed during an export, and removal. It renders previews and plays
from the quiet half into the loud half on cached frames, and reads the audio readouts and spectrum
there. It opens the saved project a second time from `braindance.local`, which the browser resolves
to loopback and gives no secure context, as a LAN editor's plain-HTTP origin has none. Its export
rows compare the lossless file's PCM sample for sample against the stored asset, once starting
inside the audio clip and once before it. `--queue` adds a job through `POST /jobs` and
`render-worker --once`, and compares that file's samples too. `--shots DIRECTORY` saves the panel
and an MP4 outside the checkout. A run that does not finish prints `DID NOT FINISH` with its stack
and exits 2.

- **`signal-disconnected`** — the renderer stops applying the audio. Fails the rows that need
  depth to change the frame and the result.
- **`mux-ignores-start`** — the export trims the song from program 0. Fails the exact-sample row.
- **`added-effect-hidden`** — an effect added at its defaults is left out of the destinations.
- **`space-keeps-control-focus`** — Space stays with a focused slider, selector or number field.
- **`text-field-loses-space`** — the text-field exception goes, so a space typed into the effect
  search starts the transport.
- **`delete-edits-target-in-place`** — deleting the target clip clears the mapping inside the
  same object, so an audio edit waiting on its analysis puts the mapping back onto the deleted
  clip and the project no longer reopens.
- **`audio-hashed-in-the-page`** — the page hashes the downloaded asset with `crypto.subtle`, so
  the plain-HTTP page cannot open the project.
- **`reset-retains-before-refusal`** — a reset pressed during an export adds its effect to the
  document before the edit is refused, and commits an undo step.
- **`cached-frame-skips-audio`** — a frame shown from the preview cache skips the audio, so the
  readouts and the spectrum stay at the last frame the renderer drew.
- **`undo-leaves-spectrum-empty`** — the paused spectrum is never rebuilt after an undo restores
  the earlier song.

## `editor-check`

The editor's controls exist, pressing them changes something, and the set of controls it has is
the set this tool knows how to drive.

```
node tools/editor-check.mjs --url http://localhost:8080 --take fixture-1g
node tools/editor-check.mjs --url http://localhost:8080 --take fixture-1g --no-render
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| take | `--take`, at least 32s, or it exits 2 naming the shortfall |
| library | four openable takes: the selected take, another clip, and two uncached takes for delayed-open checks; fewer fail a fixture assertion and skip that interaction |
| browser | a GPU browser |
| binaries | ffmpeg for section 7's real export, which `--no-render` skips |

It measures layout at three window widths. `--timeline-h` and `--tlanes-h` are the CSS custom
properties the strip's height comes from, read off the strip rather than off the root element,
because `rebuildLanes` writes the second one onto the strip itself. Sections 13 and 14 need the
state the sections before them leave. Two sweeps must never run at once, and `web/` must not be
edited under a running one.

209 controls, listed by `node tools/editor-check.mjs --mutate __enumerate__`. A mutated run is judged against the standing red set
rather than against zero, so it reports the assertions that fired beyond it and names the row a
control is required to redden — as with this one, which `syntax-check`'s own bullet control
anchors on:

- **`reveal-ignores-tracks`** — the reveal walks the clips and not their tracks, so a keyed
  parameter stays hidden.
- **`part-apply-stamps-a-revision`** — applying part of a look stamps the clip with a revision
  the gesture did not apply, which the note used to carry and the clip's stamp now does.

**Controls removed with their subject.** A control taken out in silence is a guarantee taken out
in silence, so each is recorded here with what it held. These are not runnable: the bullet form
above is reserved for controls a table still declares.

| removed control | what it guaranteed |
| --- | --- |
| `offer-ignores-take-hash` | the offer joined on the take's content hash rather than its id, so a renamed id could not resurrect an edit cut on different footage |
| `resume-fetches-the-moving-name` | pressing the chip restored the document that had been offered rather than re-reading the name the auto-save moves under it |
| `resume-restores-without-keeping` | a restore that could not be written back threw rather than leaving the screen and the file disagreeing |
| `resume-waits-for-every-list` | a neighbouring listing that refused did not hide the offer |
| `apply-says-nothing` | the note for an applied preset said what was applied; the note is gone, and `part-apply-stamps-a-revision` above controls the guarantee it carried |

**Known reds.**

| commit | rows | cause |
| --- | --- | --- |
| the tree carrying the projects page, `739 assertions, 2 failed` | section 4, `and never falls back to a rebuild, which is what resized the drawing buffer` — reading `1 fallbacks` | the take's duration, not the machine's load |
| the same | section 5, `and a double click on a key removes it` — reading `3 keys left` | the same |

Both rows are red on a 243.3s `fixture-1g` and green on a 91.2s one, at loads that overlap in
both directions. `fixture-1g` is a name and not a length: `npm run fixtures` builds it as eight
loops of whatever `captures/sample.knct` holds, and on a fresh clone that sample is
`make-sample`'s default 284 frames at 30fps, so the fixture is about 76s. Report a take's
duration beside its name whenever a verdict is being attributed. A run reddening only these two
is a re-run against a shorter take before it is a finding.

## `library-check`

One manifest over a directory of takes, one library spanning two machines joined by content hash,
a project that survives a round trip through a file, and the two removals doing what their names
say.

```
node tools/library-check.mjs
```

| needs | |
| --- | --- |
| ports | `--node-port` (8210) and `--mac-port`..`+18` (8211..8229), all free |
| fixture | `captures/sample.knct`, or `--capture` |
| browser | a GPU browser |

It takes no `--url` and spawns everything it needs, because its central claim is about two
machines reconciling and several of its mutations are in server code no served page reaches.
`reservePorts` asks the kernel about every port in the span before anything spawns and exits 2
naming what is held: a stranger already listening answers `/library/takes` just as well, so a
borrowed port is a green run proving nothing.

The restart-overlap section shoots 5000 frames at 400fps on `+17`, about 2.2 GB removed when the
section ends, restarts the grabber with a colour toggle, and needs five samples to land between
the next take's open and the closing take's close; fewer fails its window row rather than passing
the rows after it. Its concurrent-scan row and its other-spelling row need a volume that folds
case, and name themselves in the verdict as unproven on one that does not. The two-machine section
shoots on `+17` and `+18` at once, and the marks-sync section answers as the node from a stub
inside the check on `+17`.

The control sweep runs on its own node and editing machine on `+17` and `+18`. It lists every
control the library renders, requires a driver for each, and presses each one for the first thing
the press changes: a tab filters the grid, Rename opens the box on that take, Reveal puts an argv
line in a recorder, the confirm's Delete removes the file. Every driven control has a
`dead-<key>` mutation that leaves it rendered and inert and reddens that key's row, and the sweep
requires the drivers and the `dead-` mutations to name the same controls. A dialog's buttons are
reached through the control that opens the dialog, so a dead opener reddens their rows as well.

After each press the sweep shuts every dialog and waits up to five seconds for the viewer's `close`
event before it repaints. Chromium delivers that event a frame after `close()`, and the page's
repaint re-opens a viewer it still holds, so without the wait the late event releases the viewer the
next row opened (`frame undefined -> undefined` on the mark row). When the event never comes, the
repaint goes ahead and a last row, which requires the page to be shut and idle after every press,
names the press that left it open.

In the viewer section, pressing a mark waits up to five seconds for the viewer to draw. A press that
draws nothing fails the mark row with the frame the viewer stayed on, and the run goes on to the
sections after it. A lost page ends the run as `DID NOT RUN`. `dead-mark` leaves the marks
drawn with an empty seek, so it reddens every row that presses or reads a mark, the sweep's `mark`
row among them.

187 controls, listed by `node tools/library-check.mjs --mutate __enumerate__`.

**Known reds.** Three rows are flaky under machine contention. Two are
in the marks-on-the-scrubber section and are one race between a seek, `settled()` and the mark's
stamp, reading `0ms against source 150ms` or `934ms into 425ms`. The third is the descriptor row,
reading `real 19 against a baseline of 18`: its settle is a fixed 250ms against a collector that
takes 300ms to 1s. All three fail on unmutated trees as well as mutated ones and disagree with
themselves across runs of one tree, so a run reddening only these is a re-run and not a finding.

The fatal-log sweep tests each line a server printed with its paths taken out, so a checkout
whose path contains `error` reads clean, and each server it started is a row of its own, so a
fatal line is a `FAIL` row that quotes it.

## `boot-check`

After boot every control shows the value the registry holds for the selected clip; the document
door adopts a whole document or none; the undo stack is the session's and the file is the
document's.

```
node tools/boot-check.mjs
```

| needs | |
| --- | --- |
| port | 8391 free; `--port` moves it |
| fixture | none: it synthesises two captures into its own temporary directory |
| browser | a GPU browser |

It asks the kernel for the port first and exits 2 naming what holds it. The comparison is
registry-versus-control: in the fault the registry holds correct values and only the controls are
wrong, so a diff against declared defaults compares defaults with defaults and reports nothing.

- **`reset-before-the-panel-generator`** — the boot write lands before the panel generator fills
  its Maps, so it reaches no control and throws nothing. Reddens one row of nine.
- **`panel-does-not-follow-the-selection`** — the panel is written by value writes alone, so
  selecting a clip leaves every clip-scope control showing the previous clip.
- **`effect-rack-shows-every-effect`** — every installed package row shown on a fresh recorder.
- **`document-door-takes-a-clip-parameter-raw`** — the door normalises a block's track keys and
  copies plain values in raw, so a bad one is caught with earlier clips already written.
- **`the-door-normalises-a-parked-value`** — the falsification control for the row above: a value
  belonging to an absent effect held to a spec this build has not got.
- **`document-door-takes-a-clip-with-no-take`** — a clip naming no take is accepted, because the
  refusal sits inside the loop over clips whose footage changed.
- **`take-page-invents-a-name-to-save-under`** — the take page saves under a name nobody chose.
- **`the-save-writes-the-undo-stack`** — undo history written back into the file.
- **`undo-writes-the-stack-entry`** — an undo across an effect upgrade writes the entry it popped.
- **`undo-baseline-is-the-stack-entry`** — that undo leaves the entry as the baseline, so a commit
  with nothing in it records one.
- **`undo-keeps-the-version-line`** — that undo leaves a line naming a version its write replaced.
- **`reload-reads-the-line-off-the-page`** — a reload compares the versions the page stamped, so a
  rebuild erases a true line and a revert names a version no file holds.
- **`take-page-keeps-a-version-line`** — a page opened on a take reports on a document it has not got.
- **`copy-keeps-the-version-line`** — a copy keeps the line about the file it was copied from.
- **`copy-clears-the-line-it-wrote`** — a copy drops the line instead of reading it off the body it
  wrote, so an effect reload during the write leaves the copy with no line.
- **`the-load-arms-the-saved-stack-in-apply`** — `applyProject`'s tail reads `project.history`.
- **`the-load-arms-the-saved-stack-in-the-loader`** — the loader reads `doc.body.history`, which
  is the site that is load-bearing; only the synchronous door can see it.
- **`the-selection-guard-tests-the-object`** — the guard tests that the object is still in the
  array, so undoing a delete selects whichever clip inherited the slot.
- **`a-refused-take-stays-cached`** — a take refused for its capture format stays in `openTakes`
  reading as open.
- **`source-switch-keeps-old-colour`** — switching source leaves the previous take's colour flag.

## `monitor-check`

The monitor negotiates decimation on the live socket, the take never pays for it, and the picture
a decimated frame draws is the same scene coarser.

```
node tools/monitor-check.mjs
```

| needs | |
| --- | --- |
| port | 8341 free; `--port` moves it |
| fixture | `captures/sample.knct`, which `tools/fake-grabber.mjs` streams; a missing one reddens a row and stops the run |
| browser | a GPU browser for section 5; `--no-browser` drops it |

It spawns its own servers and needs none running. Its renderer section rebuilds the capture index
every run.

- **`decimate-reaches-recorder`** — decimation leaks into the recorder, so the take pays for a
  viewer.
- **`stride-ignored`** — the frame stride is never applied.
- **`divisor-ignored`** — the payload is sent whole whatever divisor was granted.
- **`grant-not-echoed`** — the echo is sent before the grant is recorded, so the setting on screen
  is not the one on the wire.
- **`start-never-refuses`** — `/record/start` stops refusing a costly monitor.
- **`refuse-ignores-loopback`** — the refusal fires for a loopback viewer too, which makes the
  product useless while every "it refused" row still passes.
- **`remote-default-eligible`** — a remote viewer defaults to full rate instead of the recording
  cap.
- **`accept-any-setting`** — any number is taken as a setting. A stride of 0 makes `frameSeq % 0`
  NaN and sends nothing, which reads as a dead sensor.
- **`bind-ignores-grid`** — the decimated block is copied into the texture without expansion.
- **`expand-shifts-by-a-block`** — the expansion reads one block across.
- **`colour-off-keeps-the-texture`** — a hello saying colour is off leaves `hasColor` set.

## `sensor-view-check`

The sensor-view button puts the free camera where the Kinect is, the angles come from the take's
own intrinsics, and pressing it writes nothing.

```
node tools/sensor-view-check.mjs --url http://localhost:8080
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080`, plus port 8131 for the section with its own capture |
| fixture | a capture in `captures/` for the private server on 8131; it throws naming the path without one |
| sensor | the record arm needs a sensor hello, which `tools/fake-grabber.mjs` also sends |
| browser | a GPU browser |

With no grabber the record arm gets no hello, its seven rows go unasked, and the tool exits 2
`UNTESTED`, which is the sensorless baseline. Arm C is anamorphic, so `fx` and `fy` differ and a
substitution between them is visible.

- **`fov-hardcoded`** — the vertical angle becomes a constant, which is right for this rig, so
  only the synthetic arms see it.
- **`tanv-uses-fx`** — the vertical half-angle taken off `fx` rather than `fy`, the one
  substitution a square sensor would hide.
- **`keyframes-on-every-surface`** — the key button is built whether or not the surface is the
  editor. It must redden the recorder rows alone.
- **`no-repaint`** — the button moves the camera and asks for no repaint.
- **`sensor-view-keys-camera`** — the button writes a camera key as well as moving the view, so
  looking at the intrinsics becomes an edit to the clip.
- **`store-answers-a-page`** — the projects store read at `/projects`, the projects page, instead
  of its listing at `/projects/all`. Only the projects store row fails; a store answering anything
  but JSON is a failed row, not a run that stops.

## `level-check`

Levelling rotates the room into its own frame, and the crop, the region, the top-down and the
sensor view all keep their meaning.

```
node tools/level-check.mjs
```

| needs | |
| --- | --- |
| port | 8377 free; `--port` moves it |
| fixture | none: the frames are planted along each pixel's own ray |
| browser | a GPU browser; without one it exits 2 |

Two of its five claims are invariants: rotating the world and the camera by the same quaternion is
a no-op, so the two pictures have to be bit-identical. Section 3 is measured two-sided, because a
one-sided "it changed" row passes on any change at all.

- **`tilt-ignored`** — the parameters are stored and drawn on their sliders and never reach the
  cloud. Section 1's control, because every comparison below it passes on a build that draws the
  same picture twice.
- **`crop-follows-tilt`** — the crop moves to the far side of the levelling, so the six faces stop
  being a place in the room.
- **`plan-box-ignores-tilt`** — the top-down draws the crop box straight off the uniforms, in the
  sensor's axes, over a cloud in the room's.
- **`plan-ignores-tilt`** — the picture levels and the box in the corner does not.
- **`crop-switch-reaches-only-the-shader`** — the switch reaches the shader and stops, so the
  top-down goes on culling what the picture shows in full.
- **`plan-skips-vertical-crop`** — the plan culls on x alone, so discarded points reappear inside
  the footprint once levelling turns sensor y into its axes.
- **`sensor-view-ignores-tilt`** — the sensor view keeps navigation's pole, so the one button
  meaning "exactly what the sensor shot" shows a rolled picture.
- **`reset-keeps-roll`** — the reset takes tilt to neutral and leaves roll behind.
- **`region-follows-tilt`** — the region is read after the model rotation instead of on the
  undisplaced position.
- **`level-order-swapped`** — the pair composed `Rz(roll) * Rx(tilt)`, which only the two-sided
  reading of a plane planted at 27 degrees of roll catches.
- **`x-not-mirrored`** — the shader goes back to a faithful port of `Registration::getPointXYZ`,
  so the cloud is a reflection of the room.
- **`plan-x-not-mirrored`** — the sign is fixed in the shader and the top-down keeps the old one.

## `hd-encoder-check`

The native pairing under encoder backlog, the key range, held colour and RGBX. No sensor, no
libfreenect2 build: the tool extracts the `HdEncoder` class out of `native/grabber.cpp` with the
output sink in `test/fixtures/hd-encoder.cpp`, links the installed TurboJPEG and reads both
identities and decoded pixels. Proves encoder correctness, not sensor throughput.

```
node tools/hd-encoder-check.mjs
```

| needs | |
| --- | --- |
| toolchain | a C++ compiler and TurboJPEG headers and library; without them it exits 2 naming what is missing |
| fixture | none: the sink blocks the first colour write while the producer submits the next |

The sink's gate is the whole of the backlog claim: colour 2 is submitted while colour 1's write is
held, so a build that borrows the newest colour for the depth already waiting misses on identity
and on decoded pixels alike. Exit 2 means it did not finish; a mutation with zero failed assertions
is NOT CAUGHT even though it exits 1.

- **`pair-borrows-newer-colour`** — the depth takes the newest colour while its own is still
  encoding, so the backlog identity and decoded-pixel rows are what fail.
- **`key-range-unbounded`** — the key scale stops being capped at 65.535 metres, and the bounded
  range and empty out-of-range rows fail.
- **`rgbx-read-as-bgrx`** — the packed format is read BGRX, so the red/blue row swaps.
- **`held-colour-gets-depth-time`** — a held colour is stamped with the depth frame's time, and
  the slow-colour identity row fails.
- **`encoder-has-no-destructor`** — the class goes back to the implicit destructor, which destroys a
  joinable thread. The early-return row runs in a forked child and fails when that child aborts.

The early-return row is the part of the grabber's failed corpus write that runs without a sensor:
an encoder left running when its scope ends is joined. The write itself happens after the device
starts, so the grabber's exit 1 on a short write needs a sensor and a filesystem that fills during
the dump, and no tool here reaches it. `grabber-stdin-check` reaches the exit 1 for a corpus file
that will not open.

## `grabber-stdin-check`

What `stop` and end-of-file on stdin do to the grabber. No sensor, no libfreenect2 build and no
port. It runs in three parts.

The reader part extracts `applyLowLight` and `pollCommands` out of `native/grabber.cpp`, compiles
them with the stubs in `test/fixtures/grabber-stdin.cpp`, and feeds them a real non-blocking pipe on
descriptor 0.

The writer part extracts the output writer, `write_message` and what it calls, and compiles it with
`test/fixtures/grabber-write.cpp`. The fixture runs the frame loop's thread and the encoder's on a
pipe the parent leaves unread. The frame writer stalls in a 512 KiB message, a stop reaches it
through the stdin its stalled wait reads, and the encoder's message starts while the frame writer
waits or after it returned. Each step waits for the one before it to have happened, so no outcome
depends on a sleep. The tool compiles the writer with the fixture's `ContendedMutex` in place of
`std::timed_mutex`. It records which writer holds it and counts the encoder's attempts that found
the frame writer holding it, so the stop goes in only once the encoder is waiting on the lock. The tool reads the stream through
`MessageParser` from `server/protocol.js`. In the built grabber a stop and a cut usually come
together, and either rule alone then refuses the next message. The fixture also separates them: a
stop with nothing cut, and a cut with no stop. The cut with no stop comes from a file whose size
limit refuses the rest of a frame and is then lifted.

The stream part builds the whole of `native/grabber.cpp` against `test/fixtures/fake-freenect2.cpp`,
which defines the libfreenect2 symbols the grabber calls behind the real headers, and runs the
result as a child. The fake device delivers synthetic frames from a thread, paced by
`FAKE_DEPTH_MS`, `FAKE_COLOUR_EVERY`, `FAKE_MAX_FRAMES` and `FAKE_REGISTER_MS`. `FAKE_OPEN_MS`
delays the device open, so a signal can arrive before the hello. The tool does not
read the child's stdout until a row says to, so the first frame fills the pipe and the capture loop
waits in a write when the stop arrives. A stop has 4000 ms. The tool kills a child still running at
the bound, and its row fails.

It proves the stop path through the real capture loop, the output waits, the encoder thread and the
teardown, and that a message cut short ends the output. The fake sensor counts the frames the
grabber takes and the frames it gives back and prints both when its device closes, so every
teardown row asserts they match. That counts the grabber's own releases. The USB link,
libfreenect2's own stop and close, and the server as the parent need a sensor and are not in it.

```
node tools/grabber-stdin-check.mjs
```

| needs | |
| --- | --- |
| toolchain | a C++ compiler for the reader and writer parts; the stream part adds TurboJPEG's headers and library. Without them it exits 2 |
| fixture | none: each row writes into the pipe and closes it itself |

The rows that hold the pipe open are the control for the rows that close it. A reader that took -1
with `EAGAIN` for end-of-file would stop on a pipe with nothing in it, and the open-pipe rows would
fail. Each stream row that stops a stalled grabber has a row ahead of it showing the grabber stalled:
no new frame for 450 ms, where depth arrives every 10 ms. The writer rows are:

- two writers and no stop: the encoder waited on the lock, and both messages arrive whole, each
  carrying only its own bytes. This is the control for a writer that refuses too much;
- a second message waiting on the lock behind a frame the stop cuts short, and one that starts after
  the frame gave up with the lock free and the pipe read empty: the frame writer reports its
  message abandoned, the second write is refused, the parent's stream is the cut frame and ends
  there, and the shipped parser holds it as one unfinished message;
- a stop with nothing cut: the frame written before the stop is whole, and a message that starts
  after the stop on a free lock, with the parent reading, is refused. This is the encoder's key
  after its colour finished;
- a cut with no stop: the output refuses the rest of a frame and then takes bytes again, and the
  next message is still refused.

The stream rows are:

- a stop line, and end-of-file, with the first frame stuck in an unread pipe;
- a stop line with the encoder thread holding the write lock on a full pipe while the frame loop
  waits for it;
- a command written while a write is stalled is applied at once and does not stop the run, the
  stalled frame completes, and the stream stays whole. This is the control for a fix that stops on
  any stdin activity;
- a stop line to a parent that is still reading, which paces its reads so a write is nearly always
  waiting: the stream ends on a message boundary. This is the control for a fix that gives a frame
  up the moment a stop is set;
- a SIGTERM while the device opens: nothing is written, not even the hello, and the run ends
  through its teardown with exit 0;
- a stop line, and end-of-file, already waiting when the first frame arrives: nothing follows the
  hello, and the one depth frame the loop took is given back;
- two exits that no stop requested, each with the encoder stalled in a write: the sensor goes quiet
  and the loop leaves on its ten-second frame timeout, and a corpus file will not open.

Exit 2 means it did not finish; a mutation with zero failed assertions is NOT CAUGHT even though it
exits 1. Each mutation runs the part it names: reader, writer or stream.

- **`eof-never-stops`** — end-of-file is compared with a value `read` never returns, and the
  closed-pipe rows fail.
- **`would-block-stops`** — -1 is read as end-of-file, and the open-pipe rows fail.
- **`eof-drops-the-commands-it-arrives-with`** — the reader returns on end-of-file before it parses
  what it read, and the same-pass row fails.
- **`stop-line-ignored`** — the `stop` line stops matching, and the stop rows fail while the
  end-of-file rows stay green.
- **`stop-matches-a-prefix`** — any line that begins `stop` stops the run, and the near-miss row
  fails.
- **`blocking-stdin-waits`**: `poll` is skipped before reading a blocking stdin, and the
  blocking-stdin rows fail when the timer interrupts `read`.
- **`cut-message-leaves-the-output-open`** — a write that gave up part-way no longer closes the
  output to the next writer, and the cut rows find its bytes after the cut, where the parser
  desyncs.
- **`cut-message-does-not-close-the-output`** — the write that gave up leaves nothing for a later
  write to refuse, and the same rows fail.
- **`new-message-after-stop`** — a writer that finds the lock free after a stop starts its message,
  and the stopped rows find it after the frame.
- **`queued-encoder-never-waits`** — the fixture starts the encoder only once the frame writer has
  returned, and the queued row finds that the encoder never found the frame writer holding the
  lock. Its other queued rows still pass.
- **`stalled-write-never-gives-up`** — a write on a full pipe keeps waiting after the stop is read,
  and every stalled-stop row hangs.
- **`stalled-write-ignores-stdin`** — nothing reads stdin while a write waits, and the stalled-stop
  rows hang and the command row sees its command unread.
- **`frame-lock-ignores-stdin`** — the loop waiting for the write lock never reads stdin, and the
  row where the encoder holds the lock hangs.
- **`stdout-left-blocking`** — stdout stays blocking, so a write sits in the kernel, and the
  stalled-stop rows hang.
- **`early-stop-keeps-the-depth-frame`** — the loop leaves on a stop without giving back the depth
  frame it took, and the rows with a stop already waiting find a frame taken and not returned.
- **`stop-before-the-hello-skips-teardown`** — a hello refused on a stop returns 1, and the
  SIGTERM row finds no teardown and exit 1.
- **`stalled-write-gives-up-at-once`** — a write gives up as soon as a stop is set, and the
  reading-parent row and the whole-stream row after the command row end on a cut frame.
- **`teardown-leaves-the-encoder-writing`** — the flag that ends an encoder's stalled write is not
  set before the join, and the frame-timeout row hangs.
- **`corpus-failure-leaves-the-encoder-writing`** — the same flag is not set before the early
  return that destroys the encoder, and the corpus row hangs.

## `vcam-check`

The OBS output serves the colour camera and the keyed one, a take recorded with colour on carries
the colour camera and never the key, and a replay of that take serves its colour camera.

```
node tools/vcam-check.mjs
```

| needs | |
| --- | --- |
| port | 8361 free; `--port` moves it |
| fixture | `captures/sample.knct`, which `tools/fake-grabber.mjs --hd` streams; without it the tool exits 2 naming the path |
| browser | a GPU browser for sections 5 and 9; `--no-browser` drops them and says so |
| binaries | ffmpeg, which builds and decodes the fixture |
| network | a non-internal IPv4 for sections 6 and 7, or it exits 2 as unproven |

The discriminator is geometric rather than perceptual: the colour camera sees 84.1 degrees where
the registered frustum sees 70.6, and the fixture plants a magenta left margin and a cyan right one
in the difference, which no upscale can invent. The keyed page cuts that same frame by the crop box
against a live depth in colour-camera space, and sections 7, 8 and 9 hold the key's wire, its bytes
and its picture the way sections 1 to 6 hold the webcam's. Section 3 records one take with nothing
watching and one with the webcam and a key page attached, and section 10 replays the first with
each colour frame numbered after its end-of-image marker, so the order it is served in is visible.

Section 10 asks which subscribers a revocation ends. A grabber restart holds them and colour off
ends them, and the recorder's accounting must lose every ended one, including a client that stopped
reading and whose socket therefore never closes. That client is asked in standby: on a running
grabber, colour off is followed by the grabber's exit, which ends every response a second time, and
the write-after-end error prunes the subscriber whether or not the reap does. The section waits out
the webcam's whole hold, `HOLD_MS` in `server/webcam.js`, which it reads from the source: 45
seconds, and no flag shortens it. It removes the fixture's capture after the first respawn, so every
later spawn fails and only the hold can end the subscriber.

- **`pose-skips-the-registry`** — the camera pose in a socket patch bypasses the registry, so four
  finite numbers are drawn as a rotation.
- **`patch-params-applied-one-at-a-time`** — the parameter half lands name by name, so a refused
  name keeps the rest and the source draws half a patch.
- **`hd-upscales-registered`** — the endpoint serves the registered colour scaled to 1080p, which
  is the plausible wrong implementation.
- **`hd-reencodes-in-flight`** — the colour payload decoded and re-encoded at the same size, so
  every geometric row passes and only the bytes differ.
- **`hd-dropped-from-take`** — the colour message reaches the webcam and never the take, so a take
  recorded with colour on has no colour camera in it.
- **`recorder-never-asks-for-colour`** — the recorder stops asking for the colour camera, so a take
  carries it only while a webcam is watched; section 3's unwatched arm is the catch and the watched
  arm stays green.
- **`rate-ignores-colour`** — the remaining-time rate sizes a colour take as depth alone, so the
  refusal to start lets one begin that the disk cannot hold.
- **`replay-serves-no-colour`** — a replay never offers the webcam its take's colour.
- **`replay-repeats-one-colour-frame`** — a replay serves one recorded colour frame over and over,
  and only section 10's order row can tell.
- **`refusal-ignores-webcam`** — the refusal loses its webcam clause, so a take starts while a
  full-rate MJPEG pull competes with the depth packets.
- **`revoke-keeps-subscribers`** — colour off sets its reason and leaves every open response
  attached and silent. Section 10's ended row and both accounting rows fail; the 503 row stays
  green, because `attach` refuses on the reason whether or not anybody was ended.
- **`restart-drops-subscribers`** — every revocation ends its subscribers, the grabber restart
  included, which makes OBS reconnect on every USB drop. Only section 10's survives-a-restart row
  fails.
- **`hold-never-expires`** — a subscriber held through a restart that never comes back stays open
  for good, and section 10's hold row fails after the hold and its margin.
- **`reap-skips-ended`** — an ended response stays counted until its socket closes, so only the
  standby accounting row fails, through the subscriber that stopped reading.
- **`key-runs-unasked`** — the key encode runs before anybody asks, on the thread the colour
  camera already holds, and section 7's first row asks while no client exists.
- **`key-never-asks`** — the socket attaches and is acknowledged, but the demand edge never
  reaches the grabber, so the writer, pair and drawing preconditions all fail.
- **`unavailable-key-costs-the-take`** — a key subscription on a link that never delivers vanishes
  from the refusal, and a depth-only recording is its falsifier through the recording route.
- **`depth-only-take-gets-live-data`** — a live message lands in a take that was asked for depth
  alone, and the file census row in section 7 is the catch.
- **`key-recovery-is-not-announced`** — the source recovery row in section 9 never fires.
- **`key-outage-keeps-picture`** — the clear on outage is gone, so the last framebuffer stays up
  where it should be transparent.
- **`key-decode-survives-outage`** — an obsolete decode is allowed to finish, and the late-decode
  transparency row in section 9 fails.
- **`operator-reconnect-keeps-old-framing`** — the server omits output restoration on connect,
  so a reconnect or reload keeps the framing it opened with.
- **`pose-not-held-for-a-late-source`** — the held pose is left out of what a connecting page is
  told, so a source that arrives while the operator is still draws its boot camera; the row that
  opens a page after the operator orbited and stopped is the catch.
- **`pair-serves-stale-depth`** — the depth stamp is one frame behind the colour it is paired with,
  the one-frame silhouette lag at the wire seam, and only section 7's pair-stamp row sees it.
- **`webcam-linger-never-fires`** — the last MJPEG subscriber goes away and the colour stream
  stays wanted forever; section 1's leaving-stops-it row is the catch.
- **`key-linger-never-fires`** — the last client goes away and the key stream stays wanted
  forever; held on `KeyStream.detach` rather than the shared `OnDemand` class, so the webcam
  linger rows stay a control.
- **`key-upscales-grid`** — the depth the page receives is the registered grid rescaled to 1080p,
  so the outer field the discriminator is planted in is gone and the page rows that read it fail.
- **`key-reencodes-in-flight`** — the served depth JPEG is re-encoded at the same size and values,
  so every geometric row passes and only the writer-log comparison fails.
- **`key-reaches-recorder`** — a type 4 lands in the recorder, and section 3's row that permits only
  hello, frame and colour messages in a take is the catch.
- **`refusal-ignores-key`** — the remote key stream vanishes from the refusal table, and the loopback
  row stays green, which is what separates this from the webcam's.
- **`key-writes-opaque`** — an opaque clear turns every rejected pixel black; the mask is still
  right, so only the page's transparency probes catch it.
- **`key-ignores-crop-faces`** — the picture stops reading the switch and all six faces, and the
  rows drive the faces one at a time so the default box containing the fixture cannot save it.
- **`key-tests-four-faces`** — only the four lateral faces keep their test, so the near and far
  rows carry the missing depth pair while the lateral cut stays green.
- **`key-tests-after-levelling`** — the crop test runs after a levelling rotation instead of in the
  sensor's axes, and section 9's bit-identity row after a 14-degree tilt catches it.
- **`zero-depth-is-nearest`** — a missing reading is treated as the near face rather than as no
  geometry, and the zero-depth hole row is the only one that fails.

The keyed runtime arms also drive an unavailable non-loopback subscription through the recording
route and inspect the depth-only file it writes; the browser arms reconnect and reload the operator,
switch colour off and on, and release a deliberately delayed decode after the outage.

## `guard-check`

A socket is held to the same origin rule the mutating routes stand behind, and nothing is on the
network unless somebody typed a flag saying so.

```
node tools/guard-check.mjs
```

| needs | |
| --- | --- |
| port | 8321 free; `--port` moves it |
| fixture | `captures/sample.knct`, served with `--replay`; the read rows ask for it by its content hash |
| network | a non-internal IPv4, or the bind half is unproven and it exits 2 |

It spawns its own servers and needs none running. Every refusal row has a positive twin, so a
server that refused every upgrade fails. A run that stops before its verdict, such as a server
that never comes up, prints `DID NOT RUN` with the count so far and the rows already fired, and
exits 2, because a crash counted as a failed assertion reads under `--mutate` as a catch.

- **`reads-answer-any-page`** — the reads a cross-origin `<img>` can start, which `originAllowed`
  cannot see: an `<img>` sends no Origin, so the header that separates it from the capture node is
  `sec-fetch-site`.
- **`upgrade-skips-origin`** — the upgrade stops checking the origin at all.
- **`listen-any-host`** — the default bind becomes `0.0.0.0`.
- **`origin-ignores-scheme`** — a parsed origin host compared against a raw Host string.
- **`host-parsed-loosely`** — the authority-shape check goes, which is the hole the scheme fix
  opened. It reddens all four malformed-Host rows, one per spelling.
- **`host-accepts-a-duplicate`** — a request carrying two `Host` lines is no longer refused. Node's
  parser keeps the first and answers 101, so the duplicate row fails and its single-`Host` twin
  stays green.
- **`host-accepts-a-name`** — the rebinding rule compares the two headers against each other,
  which a rebound browser satisfies by construction.
- **`origin-allows-null`** — the literal string `null`, which a `file://` page and a sandboxed
  iframe both send, is treated as same-origin.

## `desktop-check`

The desktop shell shows the service's own origin and no other, answers the bridge only for its own
window, reveals only a path the user chose or one inside its data folders, starts nothing for a
second launch, refuses a held port by name, and ends its service and then its own process when its
last window closes.

```
node tools/desktop-check.mjs
```

| needs | |
| --- | --- |
| port | 8480 free: the shell has no other, and the tool exits 2 naming what answers. The close launch takes a debugging port from Chromium |
| install | `npm ci` at the root for Playwright, and `npm ci --prefix desktop` for Electron |
| display | the windows open on the desktop; no GPU browser |
| binaries | Node 26 on `PATH`, `lsof`, `ps` |

It stages `desktop/` under `.desktop-check/` and runs the staged copy against the real
`server/index.js` on a scratch profile, so a mutation never touches the checkout and no real library
is written. Two kinds of launch carry the rows.

The attached run goes through Playwright's Electron support and holds the window, navigation and
bridge rows. They read the window's origin and web preferences, send the page to another host name,
another site and a file, call `window.open`, and call the four bridge functions with `dialog` and
`shell` stubbed in the main process, so no native dialog opens and nothing reaches the OS browser or
the file manager. Each refusal has a positive twin: a path of the service is allowed, and the bridge
answers the service page. A page that is not the service asks the bridge too. The reveal rows write
real files, because the bridge reveals only what exists. They ask for the three paths the dialogs
return and for a file in a data folder, and expect the bridge to show each. They ask for a file
outside every data folder, a system file, a `..` climb out of a data folder, a directory link and a
file link that lead out of one, and a path that does not exist, and expect the bridge to refuse
each. The stub for `showItemInFolder` records what the bridge handed it, and each refusal row reads
both the refusal and that the record did not grow. The same file is refused before the dialog
returns it and shown after. The second launch is a plain Electron process on the same profile, run
while the first window is minimized.

The attached run ends by closing its windows and claims nothing about exit, because Playwright holds
an exiting Electron open while its debugger is attached. The close rows run on a separate plain
Electron launch on its own profile, started with `--remote-debugging-port=0`. The tool closes the
window over Chromium's debugging endpoint, as a click on its close box would, and waits on two
deadlines. The service has `STOP_GRACE_MS` to exit, and its rows read the `service exited` line of
the app, the process table and the port. The Electron process has `APP_EXIT_MS`, 180 seconds, to end
once its service has, and its rows read that process's own exit event: it must end without a kill by
the tool, and with code 0. A kill after the wait is the failure the row reports, beside the load
average at that moment. Chromium's teardown after `app.exit` runs from seconds to minutes on a
loaded machine, so a failure of these rows under load is a rerun on a quiet machine.

The two dialogs a person reads are not driven: the Node 26 refusal is held by the unit tests of
`findNode`, and both refusals share `refuse` in `desktop/main.js`. A launch from Finder, whose
`PATH` is minimal, is unproven here, because the tool runs from a shell that has Node on `PATH`.

A run that stops before its verdict prints `DID NOT RUN` with the count so far and exits 2.

- **`navigation-allows-any-origin`** — every page is the window's own. The rows for another host
  name and another site redden. The same-origin twin stays green, and so does the file row, because
  Chromium refuses a `file:` URL from an http page whatever the shell says.
- **`popups-open-in-the-app`** — `window.open` opens a window of its own. The row counting windows
  reddens. The row for the OS browser stays green, because the handler still hands the link over.
- **`sandbox-off`** — the renderer is not sandboxed. The sandbox row reddens.
- **`bridge-skips-the-sender-check`** — the bridge answers any sender. The row that asks from a page
  that is not the service reddens, with the row for the dialog it must not open.
- **`reveal-any-absolute-path`** — the bridge reveals any absolute path. The two rows for a file
  nobody chose redden, and so do the rows for a system file, a `..` climb, the two links and a path
  that does not exist. The rows for a path a dialog returned and a path in a data folder stay green.
- **`reveal-skips-realpath`** — the path is judged as written. The rows for the directory link, the
  file link and the missing path redden. The climb row stays green, because resolving the path
  already removes a `..`.
- **`picks-are-not-recorded`** — a path a dialog returned is forgotten at once. The row for the three
  paths and the row for the file refused before its dialog redden. The data folder row stays green.
- **`close-kills-the-service`** — Quit kills the service in place of writing `stop`. The service's
  exit code and the app's exit code redden.
- **`app-exit-is-skipped`** — Quit stops the service and never calls `app.exit`. The two rows that
  read the Electron process itself redden, for the missing exit and for the missing code 0. The rows
  for the service and the port stay green, because the service ends before the app fails to.
- **`second-launch-takes-no-lock`** — a second launch is not handed over. The rows where it exits and
  where the first window returns redden. The one-service row stays green, because the held port
  refuses the second start as well.
- **`busy-port-is-not-checked`** — the held-port probe is gone. The service starts and dies on the
  port, so the rows for the named refusal and for no service output redden.

## `jobs-check`

The queue only hands a job to a machine that can reproduce it, a job carries enough to be
reproduced at all, a cancel reaches a queued job and a render under way, a worker whose queue stops
answering gives its claim up, and a render records what it ran on.

```
node tools/jobs-check.mjs
```

| needs | |
| --- | --- |
| ports | 8231, and 8232 for the forwarding proxy; `--port` and `--proxy-port` move them |
| fixture | `captures/sample.knct` via `--source`, plus a 60-frame take it synthesises |
| browser | a GPU browser |
| binaries | ffprobe |

Its server runs out of `.jobs-check/root`, a staged tree it deletes on the way out, so the store
roots the flags default to never resolve into the checkout. The worker under test is the staged
copy of `server/`, not the repo's, and it reads its renderer class out of the browser it will
render in. Some mutations are queue semantics and take `--no-render`; others need the render
block, so reading every mutation run as `--no-render` is wrong.

The budget section runs the worker twice behind the forwarding proxy, once with every heartbeat
answered 500 and once with every heartbeat left unanswered, so only the worker's own timeout ends
it. Each starts failing when the export's scratch directory appears, and `--beat 200` turns the
seven failures into about a second and a half, which the render has to outlast.
`test/render-worker.test.mjs` drives the same `runQueue` with a scripted queue and a scripted
browser and needs no port: the budget in both timings, a cancel, a lost lease, a report the queue
records as failed, and heartbeat replies that arrive after their job has ended.

- **`claim-ignores-renderer`** — `rendererMatches` returns true for every pairing, so a job pinned
  to one renderer class is handed to any worker.
- **`claim-hides-blocked`** — a claim with nothing to hand out returns an empty blocked list and a
  queue length of 0, so a job nobody can take reads as no job at all.
- **`enqueue-accepts-any-capture`** — the caller's capture list is never held to the content-hash
  rule, so a take id reaches the queue.
- **`envelope-takes-the-callers-captures`** — the footage a job renders comes from the caller's
  list instead of being derived from the clips.
- **`store-reads-any-job-version`** — the store hands out a job file of another version instead of
  listing it as refused.
- **`worker-preflights-only-the-first-capture`** — the worker asks its library about the first
  hash a job names instead of every one.
- **`attestation-passes-on-a-mismatch`** — the worker stops comparing what the page opened against
  what the job named.
- **`finish-accepts-any-state`** — the finish drops both its state test and its lease-shape test,
  so a report lands on a job that is already terminal.
- **`transitions-not-serialised`** — the transition gate stops chaining, so two transitions run
  against one record at once.
- **`jobs-serve-lease`** — the job listing stops stripping the lease, so `GET /jobs` hands out the
  token that authorises a finish.
- **`lease-optional-when-absent`** — the finish's lease-shape test goes, so a job carrying no
  lease string is finished without one.
- **`finish-ignores-lease`** — the finish stops comparing the lease it was given with the job's.
- **`requeue-refuses-all-running`** — every running job reads as still alive, so the requeue never
  reclaims one whose worker is gone.
- **`heartbeat-ignores-lease`** — the heartbeat's lease comparison goes, so another claim's beat
  renews the job.
- **`cancel-queued-does-nothing`** — a cancel of a queued job answers 200 and leaves it queued.
- **`claim-skips-environment`** — a claim records no app build, effect versions or renderer class.
- **`finish-skips-sidecar`** — a done render's sidecar is never amended with the version record.
- **`finish-records-done-over-a-failed-sidecar`** — a done report whose artifact cannot take the
  record is kept as done instead of stored as failed.
- **`worker-ignores-cancel`** — the heartbeat decision stops reading a cancel request, so a cancelled
  render runs to its end.
- **`worker-ignores-budget`** — the worker acts on every verdict but the seventh failed heartbeat, so
  a render whose queue went away runs to its end and reports done.
- **`heartbeat-stops-on-first-error`** — the worker stops beating on the first failed beat instead
  of reporting a missed one.
- **`static-serves-nothing`** — the static route throws after its `stat`, so the worker's page
  never loads.
- **`requeue-clears-renderer`** — the requeue nulls `job.renderer` as well as the claim, so the
  pin is lost.
- **`codec-read-through-prototype`** — the codec lookup drops `Object.hasOwn`, so an inherited
  name passes validation.
- **`worker-door-waved-open`** — the worker's door on an effect it has not got. It reddens the
  reason and leaves the state row green.
- **`envelope-takes-the-callers-requires`** — the effects a job needs come from a field beside the
  document instead of from it.
- **`envelope-trusts-the-documents-requires`** — the same lie one field in, with
  `project.requires` copied whole.
- **`envelope-takes-a-repeated-requires-id`** — one id claimed twice, which a membership test and
  a set test both read as claimed once.
- **`queue-takes-any-requires-shape`** — the list is taken if it happens to be an array and no
  entry is asked what it is.
- **`preflight-snapshot-is-taken-once`** — the worker's `/effects` read is memoised, so an install
  landing mid-run is invisible.
- **`preflight-asks-once`** — the retry budget is cut to one attempt, covering both of the
  worker's store readings.
- **`preflight-reads-a-failure-as-an-empty-store`** — the status, shape and entry checks come off
  that read, leaving `?? []` where they were.
- **`app-record-is-the-preview-version`** — a job's app build is the preview cache's digest of
  the browser files, so a change to the export's encoder arguments or audio mux warns nobody.
- **`queue-cannot-measure-takes`** — the queue can no longer read a take's length, so a clip
  with no length that runs past four hours is queued instead of refused at enqueue.

## `effect-check`

Installing an effect: the store's revisions, the door a package has to get through, and what
happens on a page that is already up when one lands.

```
node tools/effect-check.mjs
```

| needs | |
| --- | --- |
| port | 8281 free; `--port` moves it |
| fixture | none: no capture, no sensor, no ffmpeg |
| browser | a GPU browser |

It hands its staged server both store roots by name rather than letting them resolve, so a run
cannot leave fixtures in `effects/`. It asks the kernel for the port first and exits 2 naming what
holds it. Section 11 restarts the server and closes the browser first.

42 controls, listed by `node tools/effect-check.mjs --mutate __enumerate__`. What they all test is a page that will not boot: a
package is GLSL spliced into two programs and a table of parameters spliced into the registry,
both assembled while `web/main.js` is still evaluating, so a package that does not assemble fails
the *next* page load rather than its own install.

## `effect-conformance-check`

Every installed effect draws nothing at all when it is off.

```
node tools/effect-conformance-check.mjs --url http://localhost:8080
node tools/effect-conformance-check.mjs --mutate leaks-at-zero
```

| needs | |
| --- | --- |
| server | `--url`, default `http://localhost:8080` |
| browser | a GPU browser |

Three renders per package — the defaults, the master at zero with everything the manifest gates
raised, and the package served hollow — must be the same image byte for byte, and a fourth with
the package's own parameters raised must differ. The population comes off `GET /effects`, so a
seventeenth package is asked by existing.

- **`leaks-at-zero`** — a floor under the rain's master, so the package contributes at the term it
  is meant to be absent at. It is served over an interception rather than written, because this
  tool runs against a server somebody else started, and it reddens exactly one row: rain's drop
  equality. It is declared as a function rather than an anchored edit, so it carries no `fails:`
  field and this line is its description.

Two of `syntax-check`'s own controls anchor on the invocation above, one on the mutation name and
one on the whole command. Move or delete that line and both stop being able to run, which the
`anchors/` row reports.

## `module-check`

The boundaries in `web/`: the import graph has no cycle, every import names a file this server can
serve and a binding that file exports, mutable state crosses a boundary as a live `let` or a
setter rather than as an object anybody may write into, and a name crosses only because both ends
wanted it.

```
node tools/module-check.mjs
node tools/module-check.mjs --root <dir>
```

| needs | |
| --- | --- |
| everything | nothing at all: no port, no server, no browser, no install |

It needs nothing because every failure it is about is a failure to boot, and an instrument that
needs the page running cannot see one. Rule 4 reads the whole checkout, so four of its mutations
land outside `web/`.

It does not test the intra-module dead zone, and the run says so in its own output. Its use
question asks about a name, not a scope, so a method written in shorthand, `{ name(gl) { … } }`
with no dot in front of it, reads as a use of any import of the same name. `gpuTimer.poll` in
`web/main.js` is that shape. The miss is a false negative: a dead import this row does not find.

- **`cycle-planted`** — a side-effect import closing a cycle, so only the cycle row can redden.
- **`cycle-through-a-second-spelling`** — the same cycle through a second path spelling.
- **`import-of-a-missing-file`** — an import naming a file that is not there.
- **`import-names-a-missing-export`** — an import naming a binding the file does not export.
- **`one-spelling-for-every-module`** — one module reached under two spellings.
- **`exported-mutable-object`** — state exported as an object anybody can write into.
- **`imported-object-written-across-the-boundary`** — a write into somebody else's imported object.
- **`state-crosses-as-a-live-let`** — the shape rule's other form.
- **`state-crosses-as-a-default`** — and the same through a default export.
- **`export-form-nothing-claims`** — an export in a form no rule claims.
- **`a-barrel-re-export`** — a re-export hiding which module owns a name.
- **`write-through-a-namespace`** — a write through a namespace import.
- **`write-through-a-rename`** — the same through a renamed binding.
- **`write-from-a-page`** — a page writing into an imported binding.
- **`exemption-outlives-its-export`** — an exemption whose export is gone.
- **`exemption-covers-nothing`** — an exemption promoted to a shape it no longer covers.
- **`import-nothing-uses`** — an imported name the file never reads.
- **`import-used-under-its-far-side-name`** — an aliased import read under the wrong name.
- **`export-nothing-imports`** — an exported name nothing imports.
- **`consumer-outside-web-drops-the-name`** — a consumer outside `web/` stops reading a name.
- **`dead-import-is-not-a-consumer`** — the same the other way: the import stays, its reader stops.
- **`outside-consumer-imports-a-name-it-never-reads`** — an outside file importing a dead name.
- **`dead-bare-import`** — a bare import nothing needs.
- **`import-used-only-in-a-string`** — a name appearing only inside a string.
- **`import-used-only-as-an-object-key`** — a name appearing only as an object-literal key.
- **`namespace-hides-a-dead-export`** — a namespace import making a dead export look read.
- **`namespace-reach-cannot-be-named`** — the reach a namespace import cannot be pinned to.

## `syntax-check`

Every shipped JavaScript file parses, the constants the two languages cannot share agree, the
citations resolve, every tool is named in `CLAUDE.md`, and every `tools/*-check.mjs` is either run
by `.github/workflows/checks.yml` or named on one of its `# not-run:` lines, never both.

```
node tools/syntax-check.mjs
node tools/syntax-check.mjs --root <dir>
```

| needs | |
| --- | --- |
| everything | nothing at all |

It refuses to pass on finding no files. It walks every `docs/*.md` and `web/….js` path this
repo's prose and source cite, across the whole tree minus what `.gitignore` excludes, and fails on
one that does not resolve; a `file:line` form fails when the file has fewer lines than the
citation names. A path is checked for resolving and never for being right, so cite a function by
name.

- **`spec-drifts`** — the `.knct` decoder specification disagrees with the module it specifies.
- **`shell-id-renamed`** — a shell id the page draws is renamed out from under the markup.
- **`shell-key-undeclared`** — a shell key the page reads is not declared.
- **`web-citation-outlives-its-module`** — prose citing a `web/` module that is not there.
- **`line-citation-past-the-end`** — a citation naming a line past the end of its file.
- **`manifest-does-not-parse`** — a shipped effect manifest that does not parse.
- **`anchor-in-dead-fallback`** — a shader anchor matching its file once while sitting in a slot's
  fallback, a second copy of the shipped text that nothing compiles.
- **`anchor-duplicated-into-a-second-chunk`** — one anchor over two sites in the assembled text,
  where the edit reaches one and the count reads whole.
- **`anchor-duplicated-into-a-second-program`** — the same duplicate in the *other* program, which
  says the count sums over every assembled string rather than asking each one alone.
- **`citation-outside-the-prose`** — a citation in source rather than prose that no longer
  resolves.
- **`doc-invokes-an-undeclared-mutation`** — a `--mutate` this page offers that no tool's table
  declares, which is a run nobody can make listed as one anybody can.
- **`doc-lists-a-mutation-under-the-wrong-tool`** — one listed under a tool that does not declare
  it, which the row above cannot see because the name resolves somewhere.
- **`doc-bullets-an-undeclared-mutation`** — the other form this page offers a control in, a
  bullet naming one nothing declares.
- **`doc-line-ends-in-whitespace`** — a prose line ending in a space, which is invisible on the
  page and invisible to a clean `git diff --check`.
- **`ci-forgets-a-tool`** — a check tool the workflow neither runs nor lists as not run.
- **`ci-runs-a-tool-it-lists-as-not-run`** — a tool on both sides of the workflow's ledger.

## `cpp-check`

Both C++ files parse and typecheck, in eight configurations of the pipeline and colour-decoder
macros `native/grabber.cpp` branches on, and each `ColorDecoder` enumerator exists only on a build
carrying its decoder.

```
node tools/cpp-check.mjs
```

| needs | |
| --- | --- |
| binaries | a C++ compiler and turbojpeg's headers |
| everything else | no sensor, no prefix, no libfreenect2 build |

It parses and typechecks; it does not link and it does not run, so a call to a function present in
the headers and absent from the library is as green here as a correct one. What it closes is that
`native/grabber.cpp` — the only writer of the one artifact in this program that cannot be shot
again — has a compile gate over every branch, including the ones this machine never builds.

Four arms carry a pipeline macro combination and no decoder macro, so they also compile the empty
enum. Three more carry a colour decoder beside a pipeline — a Linux desktop, this Mac and a Jetson
— and the eighth is a plain Linux box with a decoder and no pipeline macro. Every decoder macro has
an arm defining it and an arm without it, so both sides of each decoder `#ifdef` are compiled
somewhere.

Five probes beside the arms hold the gating. Four are one per decoder: with the other three macros
on, a translation unit naming this one alone has to be refused, and the rejection has to name it.
The fifth turns all four on and requires the same unit to compile, so a refusal above is the gating
rather than a bad include path. An all-off arm beside an all-on arm cannot ask this — the two differ
only on whether any decoder exists, so one `#if defined(A) || defined(B) || defined(C) || defined(D)`
around the whole list satisfies both while every enumerator exists on every build. That is the state
in which `createRgbPacketProcessor` returns NULL for a name the grabber has already accepted.

Which processor an enumerator actually builds is not asked here, because nothing is linked.
`decoder-check` asks it. Neither reaches the CUDA pipelines: their decoder constructors sit behind
`LIBFREENECT2_WITH_CUDA_SUPPORT`, no arm defines it and both build presets pass `-DENABLE_CUDA=OFF`,
so nothing in this repo compiles them.

- **`grabber-syntax-error`** — a token-level break in the grabber.
- **`grabber-type-error`** — a wrong argument type, which is the row saying this is a semantic
  pass and not a tokeniser.
- **`opencl-branch-broken`** — a break inside the OpenCL `#ifdef` arm. It reddens 3 of the 8
  grabber rows.
- **`opengl-branch-broken`** — a break inside the Pi's arm, which is why the matrix exists: a gate
  parsing one configuration reports this green. It reddens 4 of the 8 grabber rows.
- **`vaapi-branch-broken`** — a break inside the grabber's VAAPI arm, which no build on this
  machine compiles, so it says the decoder configurations are parsed rather than listed. It
  reddens 1 of the 8 grabber rows and leaves the five probe rows alone.
- **`enum-gated-as-a-block`** — one gate around the whole enumerator list instead of one per
  decoder, which is the shape an all-off/all-on pair reports green. It reddens all 4 per-decoder
  rows, and leaves the all-four row and every grabber row green, because the grabber names an
  enumerator only inside its own `#ifdef`.
- **`harness-syntax-error`** — a break in `native/harness/reg-runner.cpp`.

## `grabber-args-check`

The grabber refuses a `--min-depth`/`--max-depth` it cannot read exactly, or a pair with no depth
between the two planes, and exits 2 before it looks for a device.

```
node tools/grabber-args-check.mjs
```

| needs | |
| --- | --- |
| binaries | what `tools/build-native.mjs` needs |
| prefix | libfreenect2 in `vendor/prefix`, from `node tools/build-native.mjs`; without it the tool exits 2 naming it |
| everything else | no sensor, no server, no fixture |

It runs `tools/build-native.mjs` on every run, because `native/build/grabber` can be older than the
source beside it. A mutation edits `native/grabber.cpp` in place, the way `decoder-check`'s edit
the library source, and the source goes back and is rebuilt on every way out, so neither tool may
run while the other, or an edit, is in flight in the same tree. The make on macOS compares
timestamps to the second, so a source written in the second its object was built in is not
recompiled: the tool writes after that second, and a mutated build whose binary hashes the same as
the unmutated one is DID NOT RUN rather than NOT CAUGHT. Every vector leads with the
grabber's `--check`, which runs the argument pass and exits before enumeration, so a machine with a
sensor answers exactly as one without. A refused row asks for exit 2 and the sentence that names
the flag and quotes the text as typed. An accepted row asks for exit 0 and `--check`'s `arguments
accepted` line. A pair refusal prints the two values as parsed, at three decimals, not as typed.
The no-flags, defaults, `--quality 0` and missing-value rows stay green under every mutation, which
confines each control to the rule it breaks.

- **`clip-accepts-inverted-range`** — the pair rule is gone, so a swapped or equal pair reaches the
  device. The four pair rows fail.
- **`depth-takes-a-numeric-prefix`** — `std::atof`'s behaviour: the leading number is kept and the
  rest dropped. The comma-decimal, trailing-unit and trailing-space rows fail.
- **`depth-accepts-non-finite`** — `inf` reaches the device and `nan` is refused only by the pair
  rule, in the pair rule's sentence. The nan and inf rows fail.
- **`depth-accepts-zero-or-negative`** — the zero and negative rows fail.

## `decoder-check`

Each `ColorDecoder` enumerator builds its own processor in the library this build loads, and the
grabber offers and defaults to what that library carries.

```
node tools/decoder-check.mjs
```

Needs `vendor/prefix` and the grabber beside it, so `npm run build:native` comes first, and a C++
compiler. No sensor is needed and none is opened: the grabber is asked only for names it refuses
inside its argument pass, before `enumerateDevices`. Constructing a `vaapi` or `tegrajpeg` pipeline
does open that decoder's own device, because its processor does that in its constructor, so those
two rows report what this machine's render node or driver answered rather than asserting it.

What it closes is that nothing else can see the mapping. `cpp-check` never links, so it reaches
the enumerator and not the processor behind it. The grabber reports the decoder by echoing the
flag it was handed, so a `ColorDecoder::TurboJPEG` that builds the VideoToolbox processor still
writes `turbojpeg colour decode` on the streaming line and `"decoder":"turbojpeg"` in the hello.
`vendor-check` pins `src/packet_pipeline.cpp` by blob hash, which catches the file changing rather
than the mapping being wrong, so re-pinning a hash after a real edit leaves the mapping unwatched.

Section 1 links the built library and asks each enumerator this build carries which processor it
made, then asks whether `CpuPacketPipeline()` and `CpuPacketPipeline(defaultColorDecoder())` make
the same one. Section 2 reads `grabber --help` against that library: the names it offers are the
decoders the library carries, and its default is the one `defaultColorDecoder()` answers. It then
spawns the grabber for each name this build does not carry, which has to exit 1 naming the missing
support, and for one no build has, which has to exit 2 and list this build's decoders and no
others. Then `--color-decoder NAME --check` for each name it does carry, which has to exit 0
having settled on that name.

The probe leaks its pipelines rather than destroying them, and gives up after 60 seconds if it
does not finish. `~AsyncPacketProcessor` sets `shutdown_` and notifies without holding
`packet_mutex_`, so a notify landing between the worker's `!shutdown_` test and its wait is lost
and `join()` never returns. A process building and dropping four pipelines back to back sits on
that window; the grabber holds one for hours and effectively never does.

That last row reaches the one step between the flag and the library: the grabber spells the
enumerator it resolved to back through its own name table and refuses a disagreement. `--check`
runs the whole argument pass and exits before it opens a bus, a device or a window, so the answer
is the same on a machine with a sensor attached and on one without.

One table in the tool carries the enumerator, the macro, the processor's own `name()` and the
flag spelling, and the probe, the expectations and the grabber rows are all read off it, so a
decoder added to libfreenect2 is asked by this tool as it stands.

Every control edits a file the build reads and rebuilds, because asking a mutated library
anything means building one. `mutateNative` in `tools/native-mutation.mjs` does it: it builds the
tree as it stands, writes the mutation in the second after that build, rebuilds, and refuses as
`DID NOT RUN` a rebuild that left the grabber and the library byte for byte as they were. The make
cmake drives on macOS compares timestamps to the second, so a source written in the second its
object was built in reads as up to date, and a control run straight after another reads as a miss
against the unmutated grabber. The source goes back and is rebuilt on the way out, including out
of a refusal, in the second after the mutated build for the same reason, and a restore that leaves
the mutated build in place says so. Ctrl-C kills the rebuild in flight rather than the script,
which runs on to its end and restores from its `exit` hook, so the tree comes back either way. Two
states it cannot put right on its own: a `SIGKILL`, and a restore whose rebuild itself fails,
which prints what to do. Both leave `vendor/prefix` built from something `git status` no longer shows, and
`npm run build:native` is what puts it back.

- **`decoder-mapping-swapped`** — `ColorDecoder::TurboJPEG` builds the VideoToolbox processor. It
  reddens the TurboJPEG row of section 1 and nothing else. `cpp-check` and `build-native` both
  report this green, which is the reason this tool exists.
- **`grabber-spelling-wrong`** — the grabber spells one enumerator as another decoder's flag. It
  reddens 2 rows on a build defaulting to VideoToolbox: the default row, and that name's `--check`
  row, because the grabber spells its own enumerator back and disagrees with itself.
  `build-native` reports this green, because it reads the offered set against the default and both
  names are real.
- **`grabber-resolves-wrong-enumerator`** — the grabber's `turbojpeg` arm resolves to
  `ColorDecoder::VideoToolbox`. It reddens that name's `--check` row on a build carrying both, and
  says nothing on a build carrying one. This is the arm no other tool compiles a wrong answer out
  of: `cpp-check` typechecks it and `decoder-check`'s section 1 never goes through it.

## `vendor-check`

`third_party/libfreenect2` is upstream v0.2.1 plus exactly the declared edits.

```
node tools/vendor-check.mjs
```

| needs | |
| --- | --- |
| everything | nothing; only files in this repo |
| optional | `vendor/prefix` for the artifact rows, or they are unproven and it exits 2 |

Each declared edit pins the blob hash the patched file must have, because "differs from upstream"
is not "contains our change". A declared edit that has quietly reverted fails too: that is what a
careless re-vendor looks like. The other rows take `third_party/libfreenect2.manifest` as
upstream, so the last row checks the manifest itself: its lines rebuild into git tree objects, and
the root must equal the tree of upstream's v0.2.1 commit, a constant read from upstream and never
from the tool's own output. That reaches every path, mode and hash in the manifest, and not the
permission bits on disk. Its mutations are delivered as functions over a staged copy of the tree,
the oracle and the manifest rather than as anchored text. Every mutation needs `vendor/prefix` as
well: without one each exits 2, `DID NOT RUN`, the source mutations included, which is why CI runs
this tool unmutated only.

- **`undeclared-edit`** — an edit nothing declares.
- **`revert-local-edit`** — a declared edit quietly put back to upstream.
- **`extra-file`** — a file upstream does not have.
- **`missing-file`** — a file upstream has and this tree does not.
- **`oracle-drift`** — the pristine upstream copy edited, so the comparison is against the wrong
  thing.
- **`stale-prefix`** — the artifact rows pointed at a prefix from an earlier build.
- **`manifest-relabel`** — a file edited and its manifest line rewritten to the new hash. Only the
  manifest row fails.

## `registration-check`

Our `Registration::apply` equals upstream's, bit for bit, on identical corpus input.

```
node tools/registration-check.mjs
node tools/registration-check.mjs --corpus captures/reg-corpus
```

| needs | |
| --- | --- |
| fixture | a corpus from `grabber --dump-corpus`, default `captures/reg-corpus` |
| binaries | cmake and a C++ compiler |
| sensor | none; the corpus was captured with one |

It builds both sides every run — a pristine upstream prefix and ours — because nothing about a
stale oracle prefix looks wrong. The comparison is an exact differing-element count, since one
wrong pixel in 217,088 is a mean around 1e-5. Build and tooling failures exit 2 and never 1, so
exit 1 here means that assertions fired, that a mutation was `NOT CAUGHT`, or that both runners
linked the same prefix, which is refused before any assertion. Read the line, not the code.

- **`filter-tolerance`** — the occlusion filter's tolerance moved by a thousandth.
- **`filter-width`** — the filter's half-width halved.
- **`filter-never-rejects`** — the occlusion test never rejects. It mutates the decision rather
  than the allocation, which segfaults.
- **`band-off-by-one`** — the threaded banding off by one, so a window straddling two threads'
  ranges is written by neither, or twice.
- **`depth-one-mm`** — one depth sample moved by a millimetre.
- **`one-lsb`** — one pixel, one least-significant bit: the comparator's sensitivity floor. It
  counts surviving pixels rather than flipping a fixed index, which can land in a dead zone.

`--mutate filter-never-rejects` also reports what fraction of pixels the filter rejects, which is
how corpus coverage is measured. `captures/` is gitignored, so a corpus is per rig: the 72-frame
one on this rig sits at 6.93%, and a capture of one static-ish scene managed 6.55%. Aim above the
first figure.

## Fixtures and the registration corpus

`captures/` is gitignored: the generators are committed and the artifacts are not. A fresh clone
has no capture at all.

```
npm run fixtures
node tools/make-sample.mjs captures/sample.knct
node tools/make-fixture.js captures/sample.knct captures/fixture-1g.knct --loops 8
```

`npm run fixtures` is those two commands with `--if-missing` on the first.

**`make-sample` refuses to overwrite an existing capture**, because the path it runs at is where a
machine with a sensor keeps real footage. Bare, it refuses and names the size and date of what it
declined to destroy. `--force` replaces. `--if-missing` leaves an existing one alone and exits 0.
It also takes `--frames`, `--fps` and `--quality`. It writes to a temporary path and renames, so a
run interrupted halfway leaves nothing for the next `--if-missing` to adopt.

`make-fixture.js` loops one short capture into a longer one. `--loops N` or `--minutes M` sets the
length; bare it loops 32 times. Every frame carries real depth and a real JPEG, and only the u64
timestamp at payload offset 8 moves, advancing across the seam by the median gap so the loop point
is not a discontinuity the index trips on.

**Size fixtures by frame count, never by duration.** A capture's frame rate is a property of the
link it was shot over, so two takes of one duration hold different numbers of frames and different
byte counts. Read the frame count off the file and size against that.

**`make-sample` produces a stand-in and not footage.** There is no depth jitter, no confidence
gate chattering on a flat wall, no dropped frames and no colour camera halving its rate in dim
light, so anything measuring those needs the sensor. It is deterministic — same arguments,
byte-identical file — and takes about 14s for 284 frames. Say which sample a number came from.

**The registration corpus is gitignored like every other capture.** Regenerate it with the sensor
attached, and vary the scene while it runs — a hand near the lens, a person against a far wall,
something occluding something further — because the occlusion filter only does work at depth
discontinuities:

```
./native/build/grabber --dump-corpus captures/reg-corpus --dump-count 40 --dump-every 45
```

`tools/fake-grabber.mjs` stands in for the sensor when a tool needs a live stream. It honours
`--no-color` and `--no-low-light`, rewriting each payload at load so the declared lengths still
describe it. `--hd` sends one 1920x1080 colour frame over and over; with `--hd-counter` frame n
carries n mod 256 as eight black and white squares below the scene, most significant bit on the
left, over a row holding the complement, so a reader can name the frame it holds.
`test/fake-grabber-counter.test.mjs` decodes them at 480x270. `--pipeline`, `--color-decoder`,
`--log`, `--quality`, `--min-depth` and `--max-depth` are accepted and ignored, and anything else
gets one line on stderr and is not refused.

## The supply-chain gate

`release-gate-check` proves this repo's gate is armed: that `.npmrc` names a minimum release age,
and that the npm doing the installing actually refuses on it. It asks twice, once for the root and
once for `desktop/`, because npm reads the `.npmrc` beside the nearest `package.json` and no other,
so the root's gate does not protect `desktop/`'s installs.

```
node tools/release-gate-check.mjs
```

| needs | |
| --- | --- |
| network | the npm registry |
| binaries | npm 11 or newer; Node 26 bundles one |

The setting is `min-release-age=2` in `.npmrc`, and **the unit is days as a plain integer**. Other
package managers in this family take minutes or seconds, which is how a wrong number gets written
here. A duration string like `2d` stops the install with `Invalid time value` rather than
proceeding ungated; the dangerous values are the ones npm accepts and nobody meant, since `0` puts
the cutoff at this instant and `-1` puts it tomorrow, and neither warns.

**Do not verify the gate with `npm config get before` or `npm config get min-release-age`.** The
first answers a date on npm 11.12.1 and `null` on 11.16.0 and 12.0.2 while the gate is enforced
identically; the second reads back null whether the file took effect or not. This tool asks npm to
resolve a package and reads the cutoff out of the refusal instead, and it runs the same query in a
directory with no `.npmrc` to prove the cutoff came from the file under test.

- **`wrong-unit`** — `min-release-age=2d`, a value npm cannot parse.
- **`no-gate`** — an `.npmrc` naming no gate.
- **`absent`** — no `.npmrc` at all, so a contributor cloning the tree inherits nothing.
- **`desktop-ungated`** — an `.npmrc` naming no gate under `desktop/` alone, with the root's gate
  untouched. Only the `desktop/` rows redden.
- **`desktop-absent`** — no `.npmrc` under `desktop/` alone.

## Command line and standby

```bash
node tools/cli-check.mjs
node tools/cli-check.mjs --no-browser
```

`cli-check` probes port 8401 and stages under `.cli-check/`. It uses `captures/sample.knct`,
the fake grabber's HD stream, ffmpeg and a GPU browser. `--no-browser` omits the UI rows.
The rows walk verbs against routes in both directions, check clean child exit and wake counters,
exercise auto-standby and MJPEG demand, hold a consumer that can never be served out of both the
wake and the idle count, and retract that refusal when a camera change makes the source servable,
keep `--wait` polling through a retry, stop a take that cannot be finalised from abandoning the owned
grabber, drive recorder and camera controls,
restore output to new sockets, refuse incompatible and unknown presets by name, and drive the record
and program pages.
Replay and absent-sensor cases use separate server instances. The first server runs at the
shipped timers and its row reads no `[timers]` line. Every later server runs with the idle tick,
the retry ladder, the absent delay and the standby grace shortened, and two rows read that the
shortened values took. The final line reports passed and
failed assertions; a crash is exit 2, never a caught mutation.

Mutation controls (`node tools/cli-check.mjs --mutate NAME`):

- `standby-is-a-bare-kill`: a stopped child respawns.
- `standby-leaves-the-retry-timer`: wake waits on an obsolete retry timer.
- `wake-reads-as-a-respawn`: a requested wake counts as failure.
- `idle-ignores-the-recorder`: a recording is considered idle.
- `standby-from-absent`: an editing station enters standby.
- `mjpeg-refuses-while-waking`: the first subscriber receives 503.
- `camera-route-bypasses-applyCamera`: an HTTP write misses the broadcast and restart.
- `wake-for-an-unserveable-source`: a request answered with a permanent 503 starts the grabber.
- `idle-counts-an-unservable-key`: a key page that can never be fed keeps the sensor running.
- `preset-refusal-names-a-path`: a preset name with no file is refused with the filesystem's
  sentence and the server's absolute path.
- `colour-return-leaves-the-old-refusal`: switching colour back on keeps the refusal colour put
  there, so the request that could now be served is refused without waking.
- `wait-gives-up-on-a-single-lost`: `sensor wake --wait` quits on one `lost` sample.
- `shutdown-abandons-a-stubborn-grabber`: a take that cannot be finalised ends the process before
  the grace period ends, leaving a grabber that ignored SIGTERM holding the sensor.
- `output-forgets-on-connect`: a new source receives no saved output.
- `preset-skips-requires`: a preset naming a missing effect is accepted.
- `verb-without-a-route`: the command table names an absent route.
- `partial-preset-retains-old-look`: a partial preset leaves existing and fresh sources with different looks.
