# Vanishify privacy policy

Last updated: 6 December 2026

Vanishify is a Chrome extension that lets you vanish from your own video in browser calls (Google
Meet, Zoom web client, Microsoft Teams on the web, WhatsApp Web) by snapping your fingers.

## The short version

Vanishify does not collect, store on any server, sell or share any data about you. It has no
accounts, no analytics and no tracking, and it makes no network requests of its own.

## What Vanishify processes, and where

Everything below happens inside your own browser, on your own computer.

- **Camera video.** While you are in a call on a supported site with your camera on, Vanishify reads your
  camera frames to detect the snap gesture, to tell you apart from your room, and to draw the
  effect. Frames are processed in memory and are never recorded or sent anywhere by Vanishify.
  The video that the call service sends to the other people in your call is handled by that
  service, exactly as it is without the extension.
- **Microphone.** Vanishify does not listen to or analyse your microphone. If "Mute mic while
  vanished" is on, it silences your microphone track while you are vanished.
- **Empty room picture.** If you use "Capture empty room", one still image of your room without you
  is saved in Chrome's local extension storage on your computer, so that you do not have to capture
  it again in the next call. It never leaves your computer. It is replaced when you capture again,
  deleted automatically if your camera view changes, and deleted when you remove the extension.
- **Settings.** Your settings (on/off, mute mic, dust speed, snap sensitivity) are saved with
  Chrome's sync storage. If you have Chrome Sync turned on, Google syncs them between your own
  devices.

## Permissions

- **storage**: saves your settings and the empty room picture described above.
- **Access to the supported call sites** (meet.google.com, zoom.us, teams.microsoft.com,
  teams.live.com, teams.cloud.microsoft, web.whatsapp.com): Vanishify only runs on these sites. It
  needs this to apply the effect to your camera there and to send the keyboard shortcut to your
  call tab. It does not read your messages, contacts, chats or anything else on these sites.

The machine learning models (hand tracking and person segmentation, from Google's MediaPipe) are
shipped inside the extension. No code or models are downloaded at run time.

## Contact

Questions or problems: open an issue at <https://github.com/1Shubham7/vanishify/issues>.
