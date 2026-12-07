import { DEFAULT_SETTINGS, SITE_PATTERNS } from '../shared/protocol.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const toggleBtn = $('toggle');
const roomImage = $('room-image');
const previewEmpty = $('preview-empty');
const previewState = $('preview-state');
const startCameraBtn = $('start-camera');

function renderRoomPreview(plate) {
  const dataUrl = plate?.dataUrl;
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
    roomImage.src = dataUrl;
    roomImage.hidden = false;
    previewEmpty.hidden = true;
    previewState.textContent = 'Saved background';
  } else {
    roomImage.removeAttribute('src');
    roomImage.hidden = true;
    previewEmpty.hidden = false;
    previewState.textContent = 'Not captured yet';
  }
}

const { plate } = await chrome.storage.local.get('plate');
renderRoomPreview(plate);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.plate) return;
  renderRoomPreview(changes.plate.newValue);
});

// Open a full extension tab: camera permission prompts and live media streams
// are unreliable in a short-lived action popup that closes when focus changes.
startCameraBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('capture.html') });
});

// Settings
const settings = { ...DEFAULT_SETTINGS, ...(await chrome.storage.sync.get(DEFAULT_SETTINGS)) };
$('enabled').checked = settings.enabled;
$('muteMic').checked = settings.muteMic;
$('speed').value = String(settings.speed);
$('sensitivity').value = String(settings.sensitivity);
const save = (patch) => chrome.storage.sync.set(patch);
$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
$('muteMic').addEventListener('change', (e) => save({ muteMic: e.target.checked }));
$('speed').addEventListener('change', (e) => save({ speed: Number(e.target.value) }));
$('sensitivity').addEventListener('change', (e) => save({ sensitivity: Number(e.target.value) }));

// Live call controls are available only after the supported call tab has started its camera.
async function callTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true, url: SITE_PATTERNS });
  if (active) return active;
  const [any] = await chrome.tabs.query({ url: SITE_PATTERNS });
  return any || null;
}

const send = async (cmd) => {
  const tab = await callTab();
  if (!tab) return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, { cmd });
  } catch {
    return undefined;
  }
};

function show(text, cls, canAct, label = 'Vanish now') {
  statusEl.textContent = text;
  statusEl.className = 'status ' + (cls || '');
  toggleBtn.disabled = !canAct;
  toggleBtn.textContent = label;
}

async function refresh() {
  const s = await send('get-state');
  if (s === null) return show('Background setup is ready. Open WhatsApp Web and start a video call to use vanish controls.', 'live', false);
  if (s === undefined) return show('Reload the WhatsApp Web tab to activate AshSnap. Your saved room background is kept.', '', false);
  if (!$('enabled').checked) return show('AshSnap is turned off. Enable it below to use vanish.', '', false);
  if (s.error) return show('Could not start: ' + s.error, '', false);
  if (!s.camera) return show('Your saved background is ready. Turn on your camera in the call.', 'live', false);
  if (s.capturePending) return show('Checking for an empty camera view. Stay out of frame...', 'live', false);
  if (!s.ready) return show('Warming up AI models...', '', false);
  if (s.state === 'vanished') return show('You are vanished.', 'gone', true, 'Reappear');
  if (s.state === 'vanishing') return show('Turning to dust...', 'gone', false);
  if (s.state === 'appearing') return show('Coming back...', 'gone', false);
  if (s.room !== 'captured') return show('No saved room detected. Capture one above before vanishing.', 'live', false);
  show('Background ready. Snap your fingers or use Vanish now.', 'live', true);
}

toggleBtn.addEventListener('click', async () => {
  await send('toggle');
  setTimeout(refresh, 150);
});

refresh();
setInterval(refresh, 700);
