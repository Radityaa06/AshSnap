// Runs in the extension's own JavaScript world on every supported call site.
// It receives the camera stream from the page-world hook, hands back the
// processed one, and connects the engine to the rest of the extension:
// settings, the saved empty room, keyboard shortcut, popup, and the pill.
//
// The engine only starts (and the AI models only load, in a hidden extension
// frame) when a site actually asks for the camera.
import { DEFAULT_SETTINGS, SHORTCUT_HINT, EV } from '../shared/protocol.js';
import { createVanishify } from '../engine/index.js';

let settings = { ...DEFAULT_SETTINGS };
let status = { state: 'visible', ready: false, camera: false, error: null, room: 'auto' };
let vanishify = null; // the engine, once loaded
let enginePromise = null;
let micMuted = false;
let countdownTimer = null;

const settingsReady = chrome.storage.sync.get(DEFAULT_SETTINGS).then((stored) => {
  settings = { ...DEFAULT_SETTINGS, ...stored };
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.plate) {
    vanishify?.restorePlate(changes.plate.newValue?.dataUrl || null);
    return;
  }
  if (area !== 'sync') return;
  for (const [key, change] of Object.entries(changes)) {
    if (key in DEFAULT_SETTINGS) settings[key] = change.newValue ?? DEFAULT_SETTINGS[key];
  }
  vanishify?.configure(settings);
  renderPill();
});

// ---- engine -------------------------------------------------------------------

function onEngineEvent(type, data) {
  switch (type) {
    case 'state': {
      status = { ...data };
      const muted = !!vanishify?.micMuted();
      if (muted !== micMuted) {
        micMuted = muted;
        document.dispatchEvent(new Event(muted ? EV.micOff : EV.micOn));
      }
      if (!countdownTimer) renderPill();
      break;
    }
    case 'capture-checking':
      flashPill('Checking that the room is empty and still...', 10000);
      break;
    case 'capture-waiting':
      flashPill(data.message, 1800);
      break;
    case 'capture-ready':
      flashPill(data.message, 1800);
      break;
    case 'capture-rejected':
      flashPill(data.reason || 'Capture was not safe. Please try again.', 5000);
      break;
    case 'captured':
      flashPill('Empty room saved. Check the preview before using AshSnap.');
      break;
    case 'plate-save':
      chrome.storage.local.set({ plate: { dataUrl: data.dataUrl, at: Date.now() } });
      break;
    case 'plate-clear':
      chrome.storage.local.remove('plate');
      break;
    case 'room-changed':
      flashPill('Your camera or room changed. Capture your empty room again for a clean vanish.', 5000);
      break;
    case 'needs-background':
      flashPill(data.message || 'Capture an empty-room background in AshSnap first.', 5000);
      break;
    case 'matting-error':
      flashPill(data.message || 'AshSnap matting failed. The original camera is still available.', 6000);
      break;
  }
}

function loadEngine() {
  enginePromise ??= (async () => {
    const v = createVanishify(onEngineEvent);
    v.configure(settings, {
      frame: chrome.runtime.getURL('ml.html'),
      local: chrome.runtime.getURL('ml-local.js'),
      base: chrome.runtime.getURL(''),
    });
    // The empty room captured in an earlier call, if any. The engine checks
    // that it still matches what the camera sees before using it.
    const { plate } = await chrome.storage.local.get('plate');
    if (plate?.dataUrl) v.restorePlate(plate.dataUrl);
    vanishify = v;
    return v;
  })();
  return enginePromise;
}

// The page-world hook puts the camera stream on a temporary <video> element
// and fires EV.wrap on it. Swap in the processed stream and say when done.
document.addEventListener(
  EV.wrap,
  async (event) => {
    const el = event.target;
    if (!(el instanceof HTMLVideoElement)) return;
    el.dispatchEvent(new Event(EV.ack));
    try {
      await settingsReady;
      if (settings.enabled && el.srcObject) {
        const v = await loadEngine();
        el.srcObject = v.wrapStream(el.srcObject);
      }
    } catch (e) {
      console.warn('[Vanishify] could not start, camera is passed through', e);
    }
    el.dispatchEvent(new Event(EV.wrapped));
  },
  true,
);

// ---- popup and keyboard shortcut ------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.cmd === 'toggle') vanishify?.toggle();
  if (msg?.cmd === 'capture' && status.camera) startCaptureCountdown();
  if (msg?.cmd === 'get-state') {
    // A call site can be made of several frames; the one that holds the camera
    // answers first. The top frame answers late, as the fallback.
    if (status.camera) sendResponse(status);
    else if (window === window.top) {
      setTimeout(() => sendResponse(status), 120);
      return true;
    }
  }
});

// ---- pill (only the local user sees this) ----------------------------------------

let pill = null;

function ensurePill() {
  if (pill?.isConnected) return pill;
  if (!document.body) return null;
  const host = document.createElement('div');
  Object.assign(host.style, {
    position: 'fixed',
    top: '14px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    pointerEvents: 'none',
  });
  const root = host.attachShadow({ mode: 'closed' });
  pill = document.createElement('div');
  // Styled through the style object, not a <style> tag, so no site's content
  // security policy can strip it.
  Object.assign(pill.style, {
    font: '500 13px/1 "Google Sans", "Segoe UI", Roboto, system-ui, sans-serif',
    color: '#fff',
    background: 'rgba(48, 25, 82, 0.92)',
    border: '1px solid rgba(190, 150, 255, 0.5)',
    borderRadius: '999px',
    padding: '9px 16px',
    boxShadow: '0 4px 18px rgba(0, 0, 0, 0.35)',
    whiteSpace: 'nowrap',
    display: 'none',
  });
  root.append(pill);
  document.body.append(host);
  return pill;
}

function setPill(text) {
  const el = text ? ensurePill() : pill;
  if (!el) return;
  el.textContent = '';
  el.style.display = text ? 'block' : 'none';
  if (!text) return;
  const dot = document.createElement('span');
  Object.assign(dot.style, {
    display: 'inline-block',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    background: '#c9a2ff',
    marginRight: '8px',
    verticalAlign: 'middle',
  });
  el.append(dot, text);
}

function renderPill() {
  if (status.state === 'vanished' || status.state === 'vanishing') {
    const mic = settings.muteMic ? ' Mic is muted.' : '';
    setPill(`You are vanished.${mic} Snap or press ${SHORTCUT_HINT} to return.`);
  } else {
    setPill('');
  }
}

function flashPill(text, ms = 1800) {
  clearInterval(countdownTimer);
  countdownTimer = setTimeout(() => {
    countdownTimer = null;
    renderPill();
  }, ms);
  setPill(text);
}

function startCaptureCountdown() {
  clearInterval(countdownTimer);
  let left = 3;
  setPill(`Step out of the camera view... ${left}`);
  countdownTimer = setInterval(() => {
    left--;
    if (left > 0) {
      setPill(`Step out of the camera view... ${left}`);
    } else {
      clearInterval(countdownTimer);
      countdownTimer = null;
      vanishify?.capture();
    }
  }, 1000);
}
