import { DEFAULT_SETTINGS, SITE_PATTERNS } from '../shared/protocol.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const toggleBtn = $('toggle');
const captureBtn = $('capture');

// ---- settings ---------------------------------------------------------------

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
    return undefined; // tab was open before the extension was installed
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
  if (s === null) return show('Open a call in Google Meet, Zoom, Teams or WhatsApp Web.');
  if (s === undefined) return show('Reload the call tab to activate Vanishify.');
  if (!$('enabled').checked) return show('Vanishify is turned off.');
  if (s.error) return show('Could not start: ' + s.error);
  if (!s.camera) return show('Turn your camera on in the call.');
  if (!s.ready) return show('Warming up...');
  if (s.state === 'vanished') return show('You are vanished.', 'gone', true, 'Reappear');
  if (s.state === 'vanishing') return show('Turning to dust...', 'gone', false);
  if (s.state === 'appearing') return show('Coming back...', 'gone', false);
  if (s.room !== 'captured') {
    return show('Ready. For a clean vanish, capture your empty room once.', 'live', true);
  }
  show('Ready. Snap your fingers to vanish.', 'live', true);
}

toggleBtn.addEventListener('click', async () => {
  await send('toggle');
  setTimeout(refresh, 150);
});
captureBtn.addEventListener('click', async () => {
  await send('capture');
  window.close();
});

refresh();
setInterval(refresh, 500);
