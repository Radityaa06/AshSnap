# AshSnap

AshSnap is a Chrome extension for WhatsApp Web video calls. Capture your empty room once, then use a finger snap or the keyboard shortcut to replace yourself with that saved room background.

## Current support

- Google Chrome on desktop
- WhatsApp Web video calls: `web.whatsapp.com`

AshSnap does not modify installed desktop meeting apps. Other web meeting platforms are not enabled in the current manifest.

## What this release does

- **Reference-background disappearance.** AshSnap uses Longpipe's browser-based neural video matting pipeline to produce a temporally-stabilised matte-only stream. AshSnap composites the saved empty-room image into the person region, keeping the surrounding camera view live.
- **Temporal stability.** Longpipe includes an optical-flow head and a temporal stabilizer to reduce frame-to-frame matte flicker.
- **Finger-snap control.** MediaPipe Hand Landmarker is used only to recognize the snap gesture; it no longer supplies the person-removal mask.
- **Pre-call room capture.** Capture and review the empty room in AshSnap before joining a call. The image is stored in Chrome local storage.
- **Manual control.** Use the extension popup or `Alt+Shift+V` to switch between the live camera and the saved room.
- **Microphone option.** AshSnap can mute the microphone while the camera is in the vanished state.

This release prioritizes clean person replacement over the previous dust-particle transition. The disappearance/reappearance uses a short smooth transition; the old dust-particle animation is not included in this matting release.

## Download for users (no terminal required)

Download the latest ready-to-install ZIP from [GitHub Releases](https://github.com/Radityaa06/AshSnap/releases/latest).

1. Download `AshSnap-Chrome-Extension.zip`.
2. Extract it to a normal folder.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Reload WhatsApp Web if it was already open.

Do not use the green **Code → Download ZIP** button. That is the source archive, not the built extension.

## First-run network requirement

The Longpipe matting model weights are downloaded by the extension from `https://cdn.longpipe.dev` the first time the matting pipeline starts. This is a model-weight download only; AshSnap processes camera frames locally in the browser and does not send camera frames to the model CDN. A connection is required for the initial model download and whenever the browser needs to fetch the weights again.

The finger-snap hand-landmark model and its MediaPipe runtime files are included in the extension package.

## Install from source

```sh
npm install
npm run models
npm run build
```

Then load the generated `dist/` folder through `chrome://extensions` → **Developer mode** → **Load unpacked**.

## Architecture

```
WhatsApp Web camera
       |
       v
page-world getUserMedia hook
       |
       v
AshSnap content script
       |
       +--> Longpipe EffectsPipeline
       |      - neural person matting
       |      - temporal optical-flow stabilisation
       |      - matte-only compositor
       |      - WebGPU / WebGL2 worker
       |
       +--> MediaPipe Hand Landmarker
              - finger-snap recognition only
       |
       v
processed MediaStream returned to WhatsApp Web
```

| Component | Responsibility |
| --- | --- |
| `src/hook/index.js` | Wraps the page's camera stream and connects the processed track to the real camera lifecycle |
| `src/content/index.js` | Connects call-site messages, settings, saved room image and microphone state |
| `src/engine/longpipe-engine.js` | Owns Longpipe, switches between live video and the saved room background, and handles snap events |
| `src/engine/ml-client.js` | Sends reduced-size frames for hand-snap recognition |
| `src/ml/models.js` | Loads MediaPipe Hand Landmarker; AshSnap does not use the MediaPipe person segmenter for compositing |
| `src/engine/snap-detector.js` | Detects the finger-snap movement from hand landmarks |
| `src/popup/` | Settings, room capture and saved-background preview |

## Development

```sh
npm test
npm run icons
node build.mjs --dev
```

Longpipe is an MIT-licensed third-party dependency. Its notice is included in `THIRD_PARTY_NOTICES.md` and in the packaged extension.

## Upstream technology

- [Longpipe source and license](https://github.com/sb2702/longpipe)
- [Longpipe browser support](https://longpipe.dev/docs/browser-support/)
- [Longpipe background input and runtime switching](https://longpipe.dev/docs/backgrounds/)
- [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker)
