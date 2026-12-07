import { DEFAULT_SETTINGS, SITE_PATTERNS } from '../shared/protocol.js';
import { loadModels, runModels } from '../ml/models.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const toggleBtn = $('toggle');
const roomImage = $('room-image');
const previewEmpty = $('preview-empty');
const previewState = $('preview-state');
const cameraVideo = $('camera-preview');
const cameraPlaceholder = $('camera-placeholder');
const captureBtn = $('capture-room');
const startCameraBtn = $('start-camera');
const stopCameraBtn = $('stop-camera');
let cameraStream = null;
let aiReady = false;
let aiLoading = false;
let analysisBusy = false;
let cameraFrame = 0;
let lastPixels = null;
let steadyCount = 0;
let canCapture = false;
let latestMask = null;
let cameraLoop = 0;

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

function captureMessage(message, tone='') {
  $('capture-status').textContent = message;
  $('capture-status').className = 'preview-help ' + tone;
}
function check(id, textId, state, message) {
  $(id).className = state;
  $(textId).textContent = message;
}
async function loadAi() {
  if (aiReady || aiLoading) return aiReady;
  aiLoading = true;
  check('ai-dot','ai-check','checking','Loading…');
  try {
    await loadModels(chrome.runtime.getURL(''));
    aiReady = true;
    check('ai-dot','ai-check','good','Ready · local');
    captureMessage('AI checks are ready. Step fully out of frame and keep the room still.');
    updateCaptureAvailability();
    return true;
  } catch (e) {
    aiReady = false;
    check('ai-dot','ai-check','bad','Unavailable · manual capture');
    captureMessage(
      'Camera is working, but AI checks could not load: ' + (e?.message || e) +
      '. You can still capture manually after the stability check; visually confirm nobody is in frame.',
      'bad'
    );
    updateCaptureAvailability();
    return false;
  } finally {
    aiLoading = false;
  }
}

async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cams = devices.filter(d => d.kind === 'videoinput');
  const select = $('camera-select');
  const selected = select.value;
  select.innerHTML = '';
  cams.forEach((cam, i) => {
    const option = document.createElement('option');
    option.value = cam.deviceId;
    option.textContent = cam.label || 'Camera ' + (i + 1);
    select.append(option);
  });
  if (selected && cams.some(c => c.deviceId === selected)) select.value = selected;
}

function updateCaptureAvailability() {
  const stable = steadyCount >= 4;
  const personClear = aiReady && !!latestMask && latestForeground < 0.012;
  const manualAllowed = !aiReady && !aiLoading;
  canCapture = !!cameraStream && stable && (personClear || manualAllowed);
  captureBtn.disabled = !canCapture;
  captureBtn.textContent = aiReady ? 'Capture empty room' : 'Capture manually · check frame';
  if (canCapture && !aiReady) {
    captureMessage('Camera is steady. AI is unavailable: make sure you are completely out of frame before manual capture.','bad');
  }
}

function stopCamera() {
  cancelAnimationFrame(cameraLoop);
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  cameraVideo.srcObject = null;
  cameraVideo.hidden = true;
  cameraPlaceholder.hidden = false;
  $('camera-live').textContent = 'CAMERA OFF';
  $('camera-state').textContent = 'Camera off';
  startCameraBtn.disabled = false;
  stopCameraBtn.disabled = true;
  captureBtn.disabled = true;
  captureBtn.textContent = aiReady ? 'Capture empty room' : 'Capture manually · check frame';
  canCapture = false;
  lastPixels = null;
  steadyCount = 0;
  latestMask = null;
  latestForeground = 1;
  check('person-dot','person-check','','Waiting');
  check('steady-dot','steady-check','','Waiting');
}

async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    captureMessage('Camera API is unavailable in this extension context. Reload AshSnap in Chrome and check camera permission settings.','bad');
    return;
  }

  startCameraBtn.disabled = true;
  try {
    const [width,height] = $('camera-quality').value.split('x').map(Number);
    const selected = $('camera-select').value;
    const constraints = {
      audio:false,
      video:{
        ...(selected ? {deviceId:{exact:selected}} : {}),
        width:{ideal:width},
        height:{ideal:height},
        frameRate:{ideal:24,max:30}
      }
    };
    cameraStream = await navigator.mediaDevices.getUserMedia(constraints);
    cameraVideo.srcObject = cameraStream;
    await cameraVideo.play();
    cameraVideo.hidden = false;
    cameraPlaceholder.hidden = true;
    $('camera-live').textContent = 'LIVE · CHECKING';
    $('camera-state').textContent = 'Camera active';
    stopCameraBtn.disabled = false;

    // Webcam acquisition and model startup are deliberately independent.
    // A model failure must never stop a valid camera preview.
    captureMessage('Camera is live. Loading the optional AI room checks…');
    cameraLoop = requestAnimationFrame(analyseCamera);
    listCameras().catch((e) => console.warn('[AshSnap] Could not list cameras', e));
    void loadAi();
  } catch (e) {
    stopCamera();
    const name = e?.name || '';
    const message = name === 'NotAllowedError' || name === 'PermissionDeniedError'
      ? 'Chrome blocked camera access. Open chrome://settings/content/camera, allow camera access for Chrome, then retry. Also check macOS System Settings → Privacy & Security → Camera.'
      : name === 'NotFoundError' || name === 'DevicesNotFoundError'
        ? 'No camera detected. Connect or enable a webcam, then retry.'
        : name === 'NotReadableError' || name === 'TrackStartError'
          ? 'The camera is busy or unavailable. Quit FaceTime, Photo Booth, Zoom and other apps using it, then retry.'
          : name === 'OverconstrainedError'
            ? 'The selected camera cannot provide that quality. Choose Default camera or 480p and retry.'
            : 'Could not open the camera (' + (name || 'unknown error') + '): ' + (e?.message || 'Check Chrome camera permissions.');
    captureMessage(message,'bad');
  }
}

let latestForeground = 1;
async function analyseCamera() {
  if (!cameraStream) return;
  if (!analysisBusy && cameraVideo.readyState >= 2 && ++cameraFrame % 6 === 0) {
    analysisBusy = true;
    try {
      // Stability is measured independently from AI so the preview remains
      // useful even on a machine where MediaPipe cannot initialise.
      const sample = document.createElement('canvas');
      sample.width=48; sample.height=27;
      const ctx=sample.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(cameraVideo,0,0,48,27);
      const pixels=ctx.getImageData(0,0,48,27).data;
      let delta=1;
      if(lastPixels) {
        let sum=0;
        for(let i=0;i<pixels.length;i+=4) sum+=(Math.abs(pixels[i]-lastPixels[i])+Math.abs(pixels[i+1]-lastPixels[i+1])+Math.abs(pixels[i+2]-lastPixels[i+2]))/3;
        delta=sum/(48*27*255);
      }
      lastPixels=pixels;
      const stable=delta<0.022;
      steadyCount=stable?steadyCount+1:0;
      const steady=steadyCount>=4;
      check('steady-dot','steady-check',steady?'good':stable?'checking':'bad',steady?'Stable':'Hold still');

      if (aiReady) {
        const bitmap = await createImageBitmap(cameraVideo);
        const result = runModels(bitmap,true);
        latestMask = result.mask;
        if (!latestMask?.data) {
          // MediaPipe may initialise successfully but fail to return a mask.
          // Treat that as unavailable AI, not as a detected person.
          aiReady = false;
          latestForeground = 1;
          check('ai-dot','ai-check','bad','No mask · manual capture');
          check('person-dot','person-check','checking','Manual visual check');
          captureMessage('AI did not return a person mask. The camera remains active; use manual capture after confirming the room is empty.','bad');
        } else {
          let count=0;
          for(let i=0;i<latestMask.data.length;i++) if(latestMask.data[i]>128) count++;
          latestForeground=count/latestMask.data.length;
          const empty=latestForeground<0.012;
          check('person-dot','person-check',empty?'good':'bad',empty?'Clear':'Person detected');
        }
      } else {
        check('person-dot','person-check','checking','Manual visual check');
      }
      updateCaptureAvailability();
      if (!canCapture && steadyCount < 4) {
        captureMessage('Hold the camera still. Person and room checks will update when ready.');
      }
    } catch(e) {
      aiReady=false;
      latestMask=null;
      check('ai-dot','ai-check','bad','Unavailable · manual capture');
      check('person-dot','person-check','checking','Manual visual check');
      captureMessage('AI analysis failed: '+(e?.message||e)+'. Camera remains active; wait for stability, then capture manually.','bad');
      updateCaptureAvailability();
    } finally {
      analysisBusy=false;
    }
  }
  if(cameraStream) cameraLoop=requestAnimationFrame(analyseCamera);
}

captureBtn.addEventListener('click',async()=>{
  if(!canCapture||!cameraStream) return;
  captureBtn.disabled=true;
  captureMessage('Checking the room before saving…');
  try {
    if (aiReady) {
      const bitmap=await createImageBitmap(cameraVideo);
      const result=runModels(bitmap,true);
      const mask=result.mask;
      if(!mask?.data) {
        aiReady=false;
        check('ai-dot','ai-check','bad','No mask · manual capture');
        const confirmed=window.confirm(
          'AshSnap could not get a fresh AI person mask. Visually confirm that you are completely out of frame and only the empty room is visible. Continue with manual capture?'
        );
        if(!confirmed) return;
      } else {
        let foreground=0;
        for(let i=0;i<mask.data.length;i++) if(mask.data[i]>128) foreground++;
        foreground/=mask.data.length;
        if(foreground>=0.012) {
          latestForeground=foreground;
          canCapture=false;
          captureMessage('A person was detected at capture time. Step fully out of frame and retry.','bad');
          return;
        }
      }
    } else {
      const confirmed=window.confirm(
        'AI person detection is unavailable. Before saving, confirm that you are completely out of frame and the camera view shows only the empty room. Continue?'
      );
      if(!confirmed) return;
    }
    const canvas=document.createElement('canvas');
    canvas.width=cameraVideo.videoWidth;
    canvas.height=cameraVideo.videoHeight;
    if(!canvas.width||!canvas.height) throw new Error('Camera has no usable video frame yet.');
    canvas.getContext('2d',{alpha:false}).drawImage(cameraVideo,0,0);
    const dataUrl=canvas.toDataURL('image/jpeg',0.96);
    const track=cameraStream.getVideoTracks()[0];
    await chrome.storage.local.set({plate:{
      dataUrl,at:Date.now(),source:aiReady?'dashboard-capture-v6':'dashboard-manual-capture-v6',
      width:canvas.width,height:canvas.height,deviceId:track.getSettings().deviceId||''
    }});
    renderRoomPreview({dataUrl});
    captureMessage('Empty-room background saved on this device. Check the preview before joining the call.','good');
    canCapture=false;
  } catch(e) {
    captureMessage('Could not capture the room: '+(e?.message||e),'bad');
  } finally {
    updateCaptureAvailability();
  }
});
startCameraBtn.addEventListener('click',startCamera);
stopCameraBtn.addEventListener('click',stopCamera);
$('camera-select').addEventListener('change',()=>{if(cameraStream)startCamera();});
$('camera-quality').addEventListener('change',()=>{if(cameraStream)startCamera();});
window.addEventListener('pagehide',stopCamera);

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

async function callTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true, url: SITE_PATTERNS });
  if (active) return active;
  const [any] = await chrome.tabs.query({ url: SITE_PATTERNS });
  return any || null;
}
const send = async (cmd) => {
  const tab = await callTab();
  if (!tab) return null;
  try { return await chrome.tabs.sendMessage(tab.id, { cmd }); }
  catch { return undefined; }
};
function show(text, cls, canAct, label='Vanish now') {
  statusEl.textContent=text;
  statusEl.className='status '+(cls||'');
  toggleBtn.disabled=!canAct;
  toggleBtn.textContent=label;
}
async function refresh() {
  const s=await send('get-state');
  if(s===null) return show('Background setup is ready. Open WhatsApp Web and start a video call to use vanish controls.','live',false);
  if(s===undefined) return show('Reload the WhatsApp Web tab to activate AshSnap. Your saved room background is kept.','',false);
  if(!$('enabled').checked) return show('AshSnap is turned off. Enable it below to use vanish.','',false);
  if(s.error) return show('Could not start: '+s.error,'',false);
  if(!s.camera) return show('Your saved background is ready. Turn on your camera in the call.','live',false);
  if(s.capturePending) return show('Checking for an empty camera view. Stay out of frame…','live',false);
  if(!s.ready) return show('Warming up AI models…','',false);
  if(s.state==='vanished') return show('You are vanished.','gone',true,'Reappear');
  if(s.state==='vanishing') return show('Turning to dust…','gone',false);
  if(s.state==='appearing') return show('Coming back…','gone',false);
  if(s.room!=='captured') return show('No saved room detected. Capture one above before vanishing.','live',false);
  show('Background ready. Snap your fingers or use Vanish now.','live',true);
}
toggleBtn.addEventListener('click',async()=>{await send('toggle');setTimeout(refresh,150);});
refresh();
const refreshTimer=setInterval(refresh,700);
window.addEventListener('pagehide',()=>clearInterval(refreshTimer));
