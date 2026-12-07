import { DEFAULT_SETTINGS, SITE_PATTERNS } from '../shared/protocol.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const toggleBtn = $('toggle');
const captureBtn = $('capture');
const roomImage = $('room-image');
const previewEmpty = $('preview-empty');
const previewState = $('preview-state');

// ---- saved empty-room preview ------------------------------------------------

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
  if (changes.plate.newValue?.dataUrl) {
    statusEl.textContent = 'Empty room saved. Check the preview above.';
    statusEl.className = 'status live';
    captureBtn.disabled = false;
  }
});

// ---- settings ----------------------------------------------------------------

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

// ---- live status of the call tab ---------------------------------------------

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
  captureBtn.disabled = !canAct;
  toggleBtn.textContent = label;
}

async function refresh() {
  const s = await send('get-state');
  if (s === null) return show('Open WhatsApp Web to use AshSnap.');
  if (s === undefined) return show('Reload the call tab to activate AshSnap.');
  if (!$('enabled').checked) return show('AshSnap is turned off.');
  if (s.error) return show('Could not start: ' + s.error);
  if (!s.camera) return show('Turn your camera on in the call.');
  if (s.capturePending) return show('Checking for an empty camera view. Stay out of frame...', 'live', false);
  if (!s.ready) return show('Warming up...');
  if (s.state === 'vanished') return show('You are vanished.', 'gone', true, 'Reappear');
  if (s.state === 'vanishing') return show('Turning to dust...', 'gone', false);
  if (s.state === 'appearing') return show('Coming back...', 'gone', false);
  if (s.room !== 'captured') return show('No verified room saved. Capture an empty room first.', 'live', true);
  show('Background saved. Check the preview, then snap to vanish.', 'live', true);
}

toggleBtn.addEventListener('click', async () => {
  await send('toggle');
  setTimeout(refresh, 150);
});

captureBtn.addEventListener('click', async () => {
  const response = await send('capture');
  if (response === null || response === undefined) return;
  statusEl.textContent = 'Step out of the camera view. Capturing in 3 seconds...';
  statusEl.className = 'status live';
});

refresh();
setInterval(refresh, 500);
