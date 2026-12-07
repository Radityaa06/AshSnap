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
  if (aiReady || aiLoading) return;
  aiLoading = true;
  check('ai-dot','ai-check','checking','Loading…');
  try {
    await loadModels(chrome.runtime.getURL(''));
    aiReady = true;
    check('ai-dot','ai-check','good','Ready · local');
  } catch (e) {
    check('ai-dot','ai-check','bad','Failed');
    throw e;
  } finally { aiLoading = false; }
}
async function listCameras() {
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
function stopCamera() {
  cancelAnimationFrame(cameraLoop);
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  cameraVideo.srcObject = null;
  cameraVideo.hidden = true;
  cameraPlaceholder.hidden = false;
  $('camera-live').textContent = 'CAMERA OFF';
  startCameraBtn.disabled = false;
  stopCameraBtn.disabled = true;
  captureBtn.disabled = true;
  canCapture = false;
  lastPixels = null;
  steadyCount = 0;
  check('person-dot','person-check','','Waiting');
  check('steady-dot','steady-check','','Waiting');
}
async function startCamera() {
  stopCamera();
  try {
    const [width,height] = $('camera-quality').value.split('x').map(Number);
    const selected = $('camera-select').value;
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio:false,
      video:{deviceId:selected?{exact:selected}:undefined,width:{ideal:width},height:{ideal:height},frameRate:{ideal:24,max:30}}
    });
    cameraVideo.srcObject = cameraStream;
    await cameraVideo.play();
    cameraVideo.hidden = false;
    cameraPlaceholder.hidden = true;
    $('camera-live').textContent = 'LIVE · AI CHECK';
    startCameraBtn.disabled = true;
    stopCameraBtn.disabled = false;
    await listCameras();
    await loadAi();
    captureMessage('Camera active. Step completely out of frame and keep the room still.');
    cameraLoop = requestAnimationFrame(analyseCamera);
  } catch (e) {
    stopCamera();
    const message = e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access for the AshSnap extension.' :
      e.name === 'NotFoundError' ? 'No camera detected. Connect a camera and retry.' :
      e.name === 'NotReadableError' ? 'Camera is being used by another app. Close it and retry.' :
      'Could not start camera or AI: ' + (e.message || e.name);
    captureMessage(message,'bad');
  }
}
async function analyseCamera() {
  if (!cameraStream || !aiReady) return;
  if (!analysisBusy && cameraVideo.readyState >= 2 && ++cameraFrame % 6 === 0) {
    analysisBusy = true;
    try {
      const bitmap = await createImageBitmap(cameraVideo);
      const result = runModels(bitmap,true);
      latestMask = result.mask;
      let foreground = 1;
      if (latestMask?.data) {
        let count = 0;
        for (let i=0;i<latestMask.data.length;i++) if (latestMask.data[i] > 128) count++;
        foreground = count/latestMask.data.length;
      }
      const empty = !!latestMask && foreground < 0.012;
      check('person-dot','person-check',empty?'good':'bad',empty?'Clear':'Person detected');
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
      canCapture=empty&&steady&&aiReady;
      captureBtn.disabled=!canCapture;
      if(canCapture) captureMessage('Room is clear and stable. Capture is ready.','good');
      else if(!empty) captureMessage('A person is detected. Step fully out of frame.','bad');
      else captureMessage('Hold the camera still while AshSnap checks the view.');
    } catch(e) {
      captureMessage('AI analysis error: '+(e.message||e),'bad');
    } finally { analysisBusy=false; }
  }
  if(cameraStream) cameraLoop=requestAnimationFrame(analyseCamera);
}
function median5(a,b,c,d,e) {
  const values=[a,b,c,d,e];
  values.sort((x,y)=>x-y);
  return values[2];
}
async function captureCleanPlate() {
  const width=cameraVideo.videoWidth, height=cameraVideo.videoHeight;
  if(!width||!height) throw new Error('Camera frame is not ready.');
  const sample=document.createElement('canvas');
  sample.width=width; sample.height=height;
  const sampleCtx=sample.getContext('2d',{willReadFrequently:true,alpha:false});
  const frames=[];
  // A short burst median reduces transient sensor speckles and one-frame
  // compression glitches. It cannot erase marks that are physically stationary.
  for(let n=0;n<5;n++) {
    if(!cameraStream) throw new Error('Camera stopped during capture.');
    sampleCtx.drawImage(cameraVideo,0,0,width,height);
    frames.push(sampleCtx.getImageData(0,0,width,height).data);
    if(n<4) await new Promise(resolve=>setTimeout(resolve,110));
  }
  const output=sampleCtx.createImageData(width,height);
  const dst=output.data, f0=frames[0], f1=frames[1], f2=frames[2], f3=frames[3], f4=frames[4];
  for(let i=0;i<dst.length;i+=4) {
    dst[i]=median5(f0[i],f1[i],f2[i],f3[i],f4[i]);
    dst[i+1]=median5(f0[i+1],f1[i+1],f2[i+1],f3[i+1],f4[i+1]);
    dst[i+2]=median5(f0[i+2],f1[i+2],f2[i+2],f3[i+2],f4[i+2]);
    dst[i+3]=255;
  }
  sampleCtx.putImageData(output,0,0);
  return sample;
}
captureBtn.addEventListener('click',async()=>{
  if(!canCapture||!cameraStream) return;
  captureBtn.disabled=true;
  captureMessage('Rechecking the room before burst capture…');
  try {
    const bitmap=await createImageBitmap(cameraVideo);
    const checkResult=runModels(bitmap,true);
    const mask=checkResult.mask;
    let foreground=1;
    if(mask?.data){let count=0;for(let i=0;i<mask.data.length;i++)if(mask.data[i]>128)count++;foreground=count/mask.data.length;}
    if(!mask||foreground>=0.012){canCapture=false;captureMessage('Person detected at capture time. Step out and retry.','bad');return;}
    captureMessage('Capturing 5 frames and filtering transient camera noise…');
    const canvas=await captureCleanPlate();
    const dataUrl=canvas.toDataURL('image/jpeg',0.97);
    const track=cameraStream.getVideoTracks()[0];
    await chrome.storage.local.set({plate:{dataUrl,at:Date.now(),source:'dashboard-burst-median-v4',width:canvas.width,height:canvas.height,deviceId:track.getSettings().deviceId||''}});
    renderRoomPreview({dataUrl});
    captureMessage('Clean-plate burst saved locally. Review it; stationary stains, reflections and objects remain part of the real room image.','good');
    canCapture=false;
  } catch(e) {
    captureMessage('Could not capture the room: '+(e.message||e),'bad');
  } finally {
    captureBtn.disabled=!canCapture;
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
