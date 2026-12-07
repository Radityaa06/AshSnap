# Ashsnap

AshSnap - snap and disappear from meetings.

A Chrome extension for video calls in the browser. Snap your fingers where the camera can see your
hand and you turn to dust and blow away. Everyone in the call sees your empty room. Snap again and
the dust flies back together.

Works in Chrome on:

| Service | Where |
| --- | --- |
| Google Meet | meet.google.com |
| Zoom | the web client (choose "Join from your browser"), app.zoom.us |
| Microsoft Teams | Teams on the web: teams.microsoft.com, teams.live.com, teams.cloud.microsoft |
| WhatsApp | WhatsApp Web video calls, web.whatsapp.com |

It cannot reach the installed desktop apps of Zoom, Teams or WhatsApp. A browser extension only
exists inside the browser.

## What it does

- **Snap to vanish, snap to return.** The snap is detected from your hand on camera (no listening
  to the microphone).
- **Dust effect, visible to everyone.** Only your body dissolves. The room behind you stays.
- **Live empty room.** After you vanish the call still gets live video of your room. Only the area
  where you are is replaced with the empty room, so nothing freezes.
- **Capture your empty room once.** Click "Capture empty room" in the popup and step out of view
  for 3 seconds. This is what makes the vanish clean: Vanishify then hides anything that does not
  look like that room (a sweater, a raised hand), not only what the person model recognises. The
  capture is saved and reused in later calls for as long as the camera sees the same room. If you
  move the camera, you are asked to capture again.
- **Without a capture** it still works, by learning the room while you move around, but a body
  part the person model misses can end up in the room.
- **Mic mutes while you are vanished** (can be turned off).
- **Keyboard shortcut:** `Alt+Shift+V` from any Chrome tab. Change it at
  `chrome://extensions/shortcuts`.
- **Private.** Everything runs in your browser. No network requests, no accounts, no analytics.

## Download for users (no terminal required)

**Recommended: download the latest ready-to-install ZIP from [GitHub Releases](https://github.com/Radityaa06/AshSnap/releases/latest).**

1. Download the `AshSnap-Chrome-Extension.zip` asset from the latest release.
2. Extract the ZIP to a normal folder.
3. In Chrome, open `chrome://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder that directly contains `manifest.json`.
5. Reload any call tab that was already open.

Do not use the green **Code → Download ZIP** button. That downloads the source code, not the built extension.

If there is no published release yet, the ready-to-install build can be downloaded temporarily from [GitHub Actions](https://github.com/Radityaa06/AshSnap/actions), under the successful workflow run's **Artifacts** section. Actions artifacts expire; GitHub Releases are the permanent public download location.

## Install (unpacked)

```sh
npm install
npm run models   # downloads the two MediaPipe models (about 24 MB)
npm run build    # writes the extension to dist/
```

Then open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick the `dist/`
folder. Reload any call tab that was already open.

## Try it without a call

```sh
npm run build && npm run demo
```

Open <http://localhost:4173/demo/>. It runs the same engine and models on your camera and shows a
live readout of what the snap detector sees (`pinch`, `reach`, `primed`) and how long the models
take, which is handy for tuning sensitivity.

## How it works

Call sites are strict about what may run in their pages. Teams forbids WebAssembly, and Zoom, Teams
and WhatsApp block downloads from outside their own servers. So Vanishify is split in three, and
each part runs where it is allowed to:

```
 call page (site's rules)        extension world (same page,        hidden extension frame
                                 separate JavaScript world)         (extension's own rules)
+------------------------+      +------------------------------+   +----------------------+
| hook.js, 4 KB          |      | content.js                   |   | ml.html / ml.js      |
| wraps getUserMedia     | <--> | engine: state machine,       |<->| hand tracking model  |
| swaps in the processed |      | WebGL room + dust renderer,  |   | person model         |
| camera, mutes the mic  |      | snap detector, settings      |   | (WebAssembly)        |
+------------------------+      +------------------------------+   +----------------------+
   stream handed over through      small copies of camera frames go out,
   a temporary <video> element     hand positions and a person mask come back
```

| Part | File | Job |
| --- | --- | --- |
| Hook | `src/hook/index.js` | Runs in the call page. Wraps `getUserMedia` so the site receives the processed camera, forwards stop and resolution changes to the real camera, silences the mic while vanished. |
| Content script | `src/content/index.js` | Runs in the extension's world. Receives the camera stream from the hook, owns the engine, settings, saved empty room, popup messages and the "You are vanished" pill (only you see it). |
| Engine | `src/engine/engine.js`, `pipeline.js` | State machine (visible, vanishing, vanished, appearing). Every camera frame passes through it; untouched frames are passed on as they are. |
| Model client | `src/engine/ml-client.js` | Sends downscaled frames to the models, one at a time. Tries the hidden frame first and falls back to running the models in the content script's world if a site blocks the frame. |
| Models | `src/ml/` | MediaPipe hand tracking and person segmentation. `index.js` is the hidden extension frame (own process, works where the page forbids WebAssembly, as on Teams); `local.js` is the in-page fallback. |
| Exposure | `src/engine/exposure.js` | Tracks how the camera's brightness drifts from the captured room, and whether the room still matches it. |
| Snap detector | `src/engine/snap-detector.js` | Thumb and middle finger pressed together, then the middle finger slams onto the palm within 300 ms. |
| Renderer | `src/engine/renderer.js`, `shaders.js` | WebGL2. Keeps the "empty room" plate, finds the person (person model OR differs from the empty room), draws the live room without them and the dust particles. |
| Popup | `src/popup/` | Settings and manual buttons. |

The list of supported sites is in `src/shared/protocol.js`; the build writes it into the manifest.

## Development

```sh
npm test         # snap detector and exposure unit tests
npm run icons    # regenerate the icons
node build.mjs --dev   # build that also runs on http://localhost, for testing
npm run package  # build and zip for the Chrome Web Store
```
