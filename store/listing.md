# Chrome Web Store listing for Vanishify

Everything to paste into the Chrome Web Store developer dashboard
(<https://chrome.google.com/webstore/devconsole>). Package to upload: `store/vanishify-1.1.0.zip`
(rebuild it with `npm run package`).

## Store listing tab

**Title** (comes from the manifest): Vanishify - Snap and Vanish for Meet, Zoom, Teams

**Summary** (comes from the manifest, 132 characters max):
Snap your fingers and vanish from Google Meet, Zoom, Teams and WhatsApp calls in a cloud of dust. Snap again to reappear.

**Category:** Fun (alternative: Communication)

**Language:** English

**Description:**

```
Vanishify - snap and disappear from meetings.

Snap your fingers in a video call and you turn to dust and blow away. Everyone in the call watches you vanish, and then sees your empty room, as if you were never there. Snap again and the dust flies back together.

No green screen. No virtual camera to install. No account. Just a finger snap.

WORKS IN CHROME ON
• Google Meet
• Zoom (web client: choose "Join from your browser")
• Microsoft Teams (Teams on the web)
• WhatsApp Web video calls

HOW IT WORKS
1. Join a call in Google Meet, Zoom, Teams or WhatsApp Web with your camera on.
2. Snap your fingers where the camera can see your hand.
3. You dissolve into dust, right in front of everyone.
4. Your room stays on screen, without you. Snap again to reappear.

WHAT YOU GET
• Snap to vanish, snap to come back. The snap is detected from your hand on camera. Vanishify never listens to your microphone.
• A real dust effect that the whole meeting sees, not only you. Only your body dissolves, your room stays.
• A live empty room. After you vanish, the call still gets live video of your room. Only the spot where you are is hidden, so nothing looks frozen.
• Capture your empty room once. Step out of view for 3 seconds and Vanishify remembers your room, so the vanish is clean. It is reused in later calls.
• Your mic mutes while you are vanished (you can turn this off).
• Keyboard shortcut. Alt+Shift+V vanishes you or brings you back from any Chrome tab, handy while presenting.
• A small reminder at the top of the call while you are invisible. Only you can see it.
• Adjustable dust speed and snap sensitivity.

GREAT FOR
• Making an exit from a meeting that nobody forgets
• Disappearing from your video call when you need a quick break, without turning your camera off
• Team calls, online classes, streams, birthday calls and harmless pranks on friends

PRIVATE BY DESIGN
Everything runs on your computer, inside your browser. Your video is never recorded or uploaded by Vanishify. No accounts, no analytics, no tracking, no network requests. The AI models (hand tracking and person detection) are included in the extension. Vanishify only runs on the call sites listed above and does not read your chats or messages.

TIPS FOR THE BEST VANISH
• Click the Vanishify icon and use "Capture empty room" once before your call.
• Keep your camera still. If you move it, capture the room again.
• Raise your hand so the camera sees it clearly, then snap.
• If you vanish by accident, lower "Snap sensitivity" in the popup.

FAQ
Does everyone see me vanish, or only me?
Everyone in the call sees it.

Does it work with Zoom, Microsoft Teams and WhatsApp?
Yes, in Chrome: the Zoom web client, Teams on the web and WhatsApp Web. It cannot work inside the installed desktop apps, because a browser extension only runs in the browser.

Can people still hear me?
By default your mic is muted while you are vanished. You can change this in the popup.

Is it free?
Yes. Vanishify is free and open source: https://github.com/1Shubham7/vanishify

Vanishify is an independent project and is not affiliated with or endorsed by Google, Zoom, Microsoft or Meta. Google Meet, Zoom, Microsoft Teams and WhatsApp are trademarks of their respective owners.
```

**Graphics** (all in `store/images/`):

| Slot | File |
| --- | --- |
| Store icon, 128x128 | `assets/icons/icon128.png` |
| Screenshot 1, 1280x800 | `screenshot-1-snap-vanish.png` |
| Screenshot 2, 1280x800 | `screenshot-2-how-it-works.png` |
| Screenshot 3, 1280x800 | `screenshot-3-empty-room.png` |
| Screenshot 4, 1280x800 | `screenshot-4-controls.png` |
| Small promo tile, 440x280 | `promo-small-440x280.png` |
| Marquee promo tile, 1400x560 | `promo-marquee-1400x560.png` |

A short video of a real vanish (YouTube link in the "Promo video" field) is the single biggest
thing you can add: it sells this extension far better than pictures.

**Homepage URL:** https://github.com/1Shubham7/vanishify
**Support URL:** https://github.com/1Shubham7/vanishify/issues

## Privacy practices tab

**Single purpose:**
Vanishify lets a user disappear from their own video in browser video calls (Google Meet, Zoom, Microsoft Teams, WhatsApp Web) with a finger snap: it shows a dust effect and then their empty room to the call, and brings them back on a second snap.

**Permission justification, storage:**
Saves the user's settings (on/off, mute mic while vanished, dust speed, snap sensitivity) and one still image of the user's empty room, which is used as the background while they are vanished. Both stay in Chrome's extension storage.

**Permission justification, host permissions** (meet.google.com, *.zoom.us, teams.microsoft.com, teams.live.com, teams.cloud.microsoft, web.whatsapp.com):
The extension only works on these video call sites. Its content scripts run there to process the user's own camera frames locally and replace them with the effect. The host permissions are also used to find open call tabs so that the keyboard shortcut (Alt+Shift+V) can be delivered to them. The extension does not read or change any other content on these sites.

**Are you using remote code?** No. All JavaScript, WebAssembly and machine learning models are included in the package.

**Data usage:** none of the data categories are collected. Tick all three certifications
(no selling of data, no use for unrelated purposes, no use for creditworthiness).

**Privacy policy URL:** https://github.com/1Shubham7/vanishify/blob/main/PRIVACY.md

## Distribution tab

Visibility: Public. Regions: all. Price: free.

## Search notes

- The title carries the main search terms (snap, vanish, Meet, Zoom, Teams). The summary and the first
  lines of the description repeat them naturally together with disappear, dust, finger snap,
  invisible, camera and video call.
- No film, character or studio names are used anywhere. The Web Store removes listings for
  trademark use and for keyword stuffing, so the listing describes the effect in plain words.
