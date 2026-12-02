# Braindance

Volumetric capture and editing for the Kinect v2. It records what the depth sensor saw, then
lets you fly a camera through the recording afterwards and render the result to video.

![A camera arcing across a recorded room, shaded by depth: the near column is warm
yellow, the far wall cool blue, and the two slide past each other as the camera
moves.](media/flythrough.gif)

**Status: experimental, maintained as a personal project.** Runs on macOS (Apple Silicon)
and on a Raspberry Pi as a capture node. There is no release cadence and no support
commitment. Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

> *Braindance* is a Cyberpunk term for a recorded experience you can step into and look
> around inside. Not affiliated with CD Projekt Red or R. Talsorian Games.

## What you need

- **A Kinect v2.** Without one you can still replay a capture and work on the browser side.
- **Node 26 or newer.**
- **macOS on Apple Silicon, or Debian / Raspberry Pi OS** for a capture node.
- **ffmpeg** for video out, on your `PATH`. Set `FFMPEG=` to the program to use another.


## Linux Specific step you might need before install

libfreenect2 comes with a udev rule you need to access the Kinect via usb. Move it to the right place and refresh rules.
```bash
sudo cp third_party/libfreenect2/platform/linux/udev/90-kinect2.rules /etc/udev/rules.d/
sudo udevadm control --reload-rules
sudo udevadm trigger
```


## Quickstart

```bash
npm install
npm run build:native      # one-time; needs the packages listed under Building the native side
npm start                 # opens the menu on http://localhost:8080
```

Skip the native build if you have no sensor.

The menu offers three things: record a take, open your projects, or browse the media library.

![The menu, under a bar reading Braindance: three cards reading RECORD, PROJECTS and
MEDIA LIBRARY.](media/menu.png)

Two shortcuts:

```bash
npm run record            # live sensor, first take armed at boot
npm run replay            # replay captures/sample.knct, no sensor needed
```

No capture ships with the repo. Record one, or build a synthetic one with
`npm run fixtures`.

### The desktop app

```bash
npm ci
npm ci --prefix desktop
npm start --prefix desktop
```

The first start downloads Electron. One window opens on the menu, served from
`http://127.0.0.1:8480`. Port 8480 has to be free, and the app refuses to start without it. Closing the window quits the app and finishes the take
being recorded. The library, projects, presets, effects and exports live in the app's data folder,
`~/Library/Application Support/Braindance` on macOS. It needs Node 26 or newer on the machine.

## Using it

### 1. Record a take

Pick **Record**, then press **record** to arm. The recorder waits for the sensor before opening
a take, so every capture carries the sensor's calibration. The panel counts frames and
shows how much recording time the disk has left.

![The record surface in Blackwall: a room drawn as a crimson point cloud, with an
application bar across the top reading Record, File, Output and View, a top-down inset in
the corner, and a panel down the left whose four tabs are Record, Framing, Effects and
Region. The Record tab is open, showing the record and mark buttons, "not recording", the
recording time left, colour camera and low light toggles, the monitor's depth and every Nth
sliders, and the OBS output settings with both source URLs.](media/viewer.png)

- **timelapse** skips frames between intervals and writes each kept frame at 30fps spacing so long shoots do not fill the disk and open ready to play.
- **mark** drops a mark at the current frame. Marks show up on the media library's scrub bar
  and the editor's ruler.
- **stop** closes the take. The `.knct` capture and its `.idx` index land in `captures/`, and
  the marks log in `captures/marks/` if you marked anything or the disk dropped frames.
- `R` and `M` do the same two things from the keyboard.

The panel has four tabs. **Record** arms the sensor and points the OBS output somewhere.
**Framing** levels the room and sets the clip box. **Effects** is everything about how the
cloud is drawn. **Region** holds displacement and the region box. The application bar above them
carries the project, the export and the OBS status, and is the same on every surface.

The **Effects** tab's preset picker holds the twelve shipped looks. Pick one to apply it.
Shipped presets cannot be overwritten. **save** writes your own to `presets/`, and **export**
and **import** move presets between machines as JSON. To put one clip's look on another clip,
select the first, press **copy look** in the clip controls, then select the other and press
**paste look**. Every slider underneath stays adjustable, and a changed row grows a **↺** that
resets just that one.
[Presets](docs/reference.md#presets) lists the twelve.

![The same surface with the Effects tab open. The Preset picker is expanded over the
panel, listing none, blackwall, cascade, contour, depth, ember, ghost, grille, rgb, rift and
tearline with blackwall highlighted. Underneath it the Blackwall, Glitch and Points groups
each carry sliders with values, and a changed row shows a reset arrow.](media/look.png)

Effects are packages on disk. Press **+ add effect** in the sidebar to search the installed
packages. **Remove** takes one out of the project, resetting its values and deleting its
tracks as one undoable edit.
[Installing an effect](docs/reference.md#installing-an-effect-and-taking-one-away) has the
package layout, the routes and the flags.

### 2. Find it in the media library

Pick **Media library** on the menu, or the link in any surface's header.

![The media library: four take cards of identical size with depth thumbnails, each showing its
duration, LOCAL badge, size, frame count, mark count and date above a New project from
this take, a Delete and a three-dot menu. A filter row above them reads ALL 4, LOCAL 4,
NODE ONLY 0 and BOTH 0, and the application bar carries a link back to the menu, Projects
and Media library beside each other with Media library marked, and reads 4 takes, 04:58 and a linked
node.](media/library.png)

Every take is a tile with its poster, duration, size, frame count, mark count and date. Skim a
poster to scrub it. Tap to open it large, then arrow keys step a frame and up and down move
between takes. The **⋯** menu holds **rename**, **show in the file manager** and **reclaim on
node**. A take flagged **2 names** is one take filed under two names; its menu removes either one. Started with `--node http://<capture-node>:8080`, the library also lists that node's
takes, and the filter row splits it into *local*, *node only* and *both*.

### 3. Start a project

**New project from this take** creates a project named after the take and opens the editor.

Projects save themselves. Every change that lands on the undo stack is written to the
project's file, so there is no save button. **Projects** on the menu lists them, last written
first, with a thumbnail of the edit you can drag through. That is where you rename, duplicate
or delete a project.

![The projects page: two rows, each a wide depth thumbnail of the edit beside the project
name, when it was last written, its clip count, its shape and its rate, with a three-dot
menu at the right. A New project button sits above them and the application bar reads
2 projects, with Projects marked beside Media library.](media/projects.png)

In the editor the cloud draws on the left, the keyed camera path with it and in the top-down
inset, and the timeline underneath.

![The editor in depth shading, the room drawn cyan through orange by distance. A keyed
camera path arcs above it as a line of five nodes with the program camera's frustum
sitting on it, and the top-down inset repeats the same arc. The panel on the left is on
its Camera tab, offering add key, delete key and set viewport to camera. Underneath, the
transport reads a program clock of 00:10.967 against the same source time, and the
timeline's camera lane says 5 keys with a diamond under each.](media/editor.png)

Drag to orbit, scroll to zoom, right-drag to pan, `H` hides the panel.
[The controls reference](docs/reference.md#viewer-and-timeline-controls) has the timeline's
navigation. On a canted mount,
[level the room](docs/reference.md#levelling-a-canted-mount) first.

Press **Audio** in the timeline to import a song. In the Audio panel, choose a clip, one of its
effects and a parameter. **Depth** adds the audio signal to the parameter's value or keys. The
spectrum shows the input and the signal after EQ, and the readouts show the base, the signal and
the result. Drag the audio lane to move the song. Playback and video exports carry the song. A
project holds one song and one mapping; [the reference](docs/reference.md#audio) has the rest.

### 4. Key a camera move

Park the playhead, orbit to the pose you want, and press **add key** on the panel's **Camera**
tab. Move, orbit, press again. Dragging a path node in the view or the top-down moves the
key. **delete key** removes the key under the playhead, and **set viewport to camera** puts
your eye where the program camera stands. The keyframe arrows beside the transport step
between keys.

To try a move from the current view, park the playhead and choose **Camera move…** on the
**Camera** tab. Pick **Slow push**, **Sideways reveal** or **Arc** to watch it on the take.
Set the duration and choose **Replay preview** to watch it again. **Apply** writes camera
keys over the displayed range. Drag them to adjust the shot, or undo the whole move in one
step. **Cancel** returns you to the starting view.

![The same synthetic gallery shot with a slow push, a sideways reveal and an arc, playing side by side.](media/camera-moves.webp)

Two clocks read under the transport. **program** is a position in the output, **source** a
position in the capture. At 1.00× they advance together. Pulling **speed** makes them
diverge, so the footage slows while the camera keeps its own pace. See
[program time](docs/architecture.md#program-time-is-the-edit-coordinate).

Nearly every slider has a keyframe button, so a clip can dissolve from depth into Blackwall
under the playhead. `depth ÷`, `every Nth` and `render %` are view settings, not part of the
frame, so they are neither saved with the clip nor exported.

**View → Previews** renders the in/out range for cached playback. It follows
the authored camera path, or the current free-camera view when you leave that camera still.
**Render while idle** starts after you stop interacting; **Render range** waits for playback to
stop, then starts. The band under the time ruler marks ready frames, and the readiness beside the
settings counts them. Changing the edit or viewpoint returns to live rendering until matching
previews are ready.

### 5. Export a video

Aspect ratio and frame rate belong to the project: set them under **Project settings…** in the
**File** menu. Then set **in** and **out** on the timeline bar, open **Export** in the **Output**
menu (`⌘E`), pick a resolution, a format and a name, and press **Export**.

![The Export dialog. A Deliverable select with a new button, reading 1920x1080 h264
underneath; a Resolution of 1920x1080; a Format row of MP4, MOV and PNG sequence with MP4
selected; an Output name whose placeholder is the take's id; a Trim line reading
00:00.000 to end, 10.80s at 30fps; and save a copy and Export at the
foot.](media/export.png)

| Format | What it is | Use it for |
| --- | --- | --- |
| MP4 | h264 | sending to someone |
| MOV | ProRes 422 HQ, 10-bit 4:2:2 | grading in another editor |
| PNG sequence | one file per frame in a directory | compositing |

The render runs in the page and lands in its own directory under `exports/` on the server.
LibreWolf, and Firefox with `privacy.resistFingerprinting` on, refuse an export larger than 2048
pixels on a side. Export those from another browser.
**save a copy…** puts the file anywhere through the browser's file picker. It is disabled in a
browser without one, and for a PNG sequence, which is a directory.

Renders can also be queued from the command line without the browser. See
[batch rendering](docs/reference.md#batch-rendering).

## Streaming to OBS

Three outputs, all listed with copy buttons under **Output to OBS** in the **Output** menu:

| What | How | What it is |
| --- | --- | --- |
| the viewport | browser source on `/program` | this renderer at a fixed size, no chrome |
| the webcam | browser source on `/camera.mjpg` | the colour camera's own 1920x1080 frame |
| the keyed webcam | browser source on `/key` | the same frame with everything outside the crop box cut away, alpha to OBS |

Add a *Browser Source*, paste the URL, set *Width* and *Height*. The webcam is always
1920x1080. The viewport is whatever you set in the panel, and has two modes: *program camera*
frames the keyed camera, *mirror* follows what the operator is orbiting. OBS's own virtual
camera publishes either one to Zoom or Meet.

The keyed webcam cuts the frame by the crop box in sensor metres, and the depth behind the
cut is the same floor plan the cloud draws, so it is a hole in the picture, not a body
matte. Turning the colour camera off restarts the grabber and drops a live webcam mid-call.
`/camera.mjpg` and `/key` serve the camera to anything that can reach the port, so read
[SECURITY.md](SECURITY.md) before passing `--host 0.0.0.0`.

In OBS, enable **Shutdown source when not visible** so a hidden source releases the sensor.

## Command line client

```bash
npm link
braindance status
braindance sensor standby
braindance sensor wake --wait
braindance camera color on
braindance camera low-light off
braindance record start
braindance record start --interval 5
braindance record mark
braindance record stop
braindance output mode camera
braindance output size 1920x1080
braindance output preset "Look name"
braindance output set exposure=1.5
braindance presets
braindance takes
braindance jobs
```

Use `node bin/braindance.mjs` without linking. Use `--url http://HOST:8080` or set
`BRAINDANCE_URL` to select the server. Add `--json` for scripts.

Keep `npm start` running. The sensor enters standby after 600 seconds without a consumer.
Use `npm start -- --standby-after 0` to keep it awake, or press **Standby** on the record surface.
Opening an OBS source, a record tab, or starting a take wakes it. Close record tabs to let it idle.
Allow several seconds for the picture to return; see [standby timing](docs/performance.md#standby-timing).

For login startup on macOS, save this as `~/Library/LaunchAgents/eu.tim.braindance.plist`,
replace both absolute paths, and run `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/eu.tim.braindance.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>eu.tim.braindance</string>
  <key>WorkingDirectory</key><string>/absolute/path/to/braindance</string>
  <key>ProgramArguments</key><array><string>/absolute/path/to/node</string><string>server/index.js</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
```

On Linux or a Pi, save this as `~/.config/systemd/user/braindance.service`, replace both paths,
and run `systemctl --user enable --now braindance.service`:

```ini
[Unit]
Description=Braindance sensor
[Service]
WorkingDirectory=/absolute/path/to/braindance
ExecStart=/absolute/path/to/node server/index.js
Restart=on-failure
TimeoutStopSec=25
[Install]
WantedBy=default.target
```

## Building the native side

Both builds are one-time and offline. libfreenect2 lives at `third_party/libfreenect2`
(upstream v0.2.1 plus the edits declared in `third_party/UPSTREAM.md`) and builds into the
gitignored `vendor/prefix`.

```bash
brew install libusb jpeg-turbo cmake                       # macOS
sudo apt install libusb-1.0-0-dev libturbojpeg0-dev cmake \
                 libglfw3-dev libgl1-mesa-dev              # Debian / Raspberry Pi OS
npm run build:native
```

`build:native` picks the `macos` preset (OpenCL) or the `linux` preset (OpenGL, for the Pi)
from the platform and ends by running the grabber it just built. The GL packages on the Debian
line are required: without them libfreenect2 builds a CPU-only library, and the build refuses
that. `node tools/build-native.mjs --help` lists the overrides. `npm run build:native -- --stage DIR`
also writes a copy of the grabber and its libraries that runs from wherever `DIR` is moved to; Linux
needs `patchelf` for it.

## Going deeper

- **[docs/reference.md](docs/reference.md)**: the command line, the controls, levelling,
  the readings, presets, effects and batch rendering.
- **[docs/architecture.md](docs/architecture.md)**: how the pieces fit, program time, the
  effect store and the `.knct` wire format.
- **[docs/performance.md](docs/performance.md)**: what things cost, with the measurements.
- **[CONTRIBUTING.md](CONTRIBUTING.md)**: what you can work on without a sensor, and how
  changes are proven.
