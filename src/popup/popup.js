import { DEFAULT_SETTINGS, SITE_PATTERNS } from '../shared/protocol.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const toggleBtn = $('toggle');
const roomImage = $('room-image');
const previewEmpty = $('preview-empty');
const previewState = $('preview-state');
const cameraVideo = $('camera-preview');
const cameraState = $('camera-state');
const startCameraBtn = $('start-camera');
const captureRoomBtn = $('capture-room');
const stopCameraBtn = $('stop-camera');
let previewStream = null;
let capturing = false;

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

// Capture a still directly from the extension popup, before a call exists.
async function startCameraPreview() {
  try {
    previewStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
    });
    cameraVideo.srcObject = previewStream;
    cameraVideo.hidden = false;
    $('camera-placeholder').hidden = true;
    await cameraVideo.play();
    cameraState.textContent = 'Camera preview active';
    startCameraBtn.hidden = true;
    captureRoomBtn.disabled = false;
    stopCameraBtn.hidden = false;
    statusEl.textContent = 'Frame the room, then step completely out of view and capture.';
    statusEl.className = 'status live';
  } catch (error) {
    const reason = error?.name === 'NotAllowedError'
      ? 'Camera permission was denied. Allow camera access for AshSnap in Chrome site settings.'
      : 'Could not start the camera. Check that it is connected and not being used by another app.';
    statusEl.textContent = reason;
    statusEl.className = 'status';
  }
}

function stopCameraPreview() {
  previewStream?.getTracks().forEach(track => track.stop());
  previewStream = null;
  cameraVideo.srcObject = null;
  cameraVideo.hidden = true;
  $('camera-placeholder').hidden = false;
  cameraState.textContent = 'Camera off';
  startCameraBtn.hidden = false;
  captureRoomBtn.disabled = true;
  stopCameraBtn.hidden = true;
}

startCameraBtn.addEventListener('click', startCameraPreview);
stopCameraBtn.addEventListener('click', stopCameraPreview);

captureRoomBtn.addEventListener('click', async () => {
  if (!previewStream || capturing || !cameraVideo.videoWidth) return;
  capturing = true;
  captureRoomBtn.disabled = true;
  statusEl.textContent = 'Step out of view. Capturing in 3 seconds...';
  statusEl.className = 'status live';
  cameraState.textContent = 'Capture countdown';
  await new Promise(resolve => setTimeout(resolve, 3000));
  try {
    if (!previewStream || !cameraVideo.videoWidth) throw new Error('Camera preview stopped.');
    const canvas = document.createElement('canvas');
    canvas.width = cameraVideo.videoWidth;
    canvas.height = cameraVideo.videoHeight;
    const context = canvas.getContext('2d', { alpha: false });
    context.drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.94);
    await chrome.storage.local.set({ plate: { dataUrl, at: Date.now(), source: 'pre-call-popup' } });
    renderRoomPreview({ dataUrl });
    statusEl.textContent = 'Background saved on this device. Check the preview before joining your call.';
    statusEl.className = 'status live';
    cameraState.textContent = 'Background captured';
  } catch (error) {
    statusEl.textContent = error.message || 'Could not save the background. Try again.';
    statusEl.className = 'status';
  } finally {
    capturing = false;
    captureRoomBtn.disabled = !previewStream;
  }
});

window.addEventListener('unload', stopCameraPreview);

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
