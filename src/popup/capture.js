import { loadModels, runModels } from '../ml/models.js';

const $=id=>document.getElementById(id);
const video=$('preview'),status=$('status'),start=$('start'),capture=$('capture'),stop=$('stop'),save=$('save'),retake=$('retake');
const overlay=$('overlay'),overlayCtx=overlay.getContext('2d');
let stream=null,modelsReady=false,modelsLoading=false,latestMask=null,latestFrameScore=1,stableFrames=0,lastSmallFrame=null,lastAnalysis=0,raf=0,pendingImage=null,captureAllowed=false,deviceId='';
const statusText=(message,type='')=>{status.textContent=message;status.className='status '+type;};
function indicator(id,textId,state,message){$(id).className='dot '+state;$(textId).textContent=message;}
function showSaved(plate){if(plate?.dataUrl){$('saved').src=plate.dataUrl;$('saved').hidden=false;$('empty').hidden=true;$('saved-state').textContent='Saved on this device';}else{$('saved').hidden=true;$('empty').hidden=false;$('saved-state').textContent='No saved room';}}
const stored=await chrome.storage.local.get('plate');showSaved(stored.plate);
chrome.storage.onChanged.addListener((c,a)=>{if(a==='local'&&c.plate)showSaved(c.plate.newValue);});

async function loadAi(){if(modelsReady||modelsLoading)return;modelsLoading=true;indicator('model-indicator','model-status','warn','Loading MediaPipe models…');try{await loadModels(chrome.runtime.getURL(''));modelsReady=true;indicator('model-indicator','model-status','good','Ready · local processing');}catch(e){indicator('model-indicator','model-status','bad','Could not load AI models');throw e;}finally{modelsLoading=false;}}
async function enumerateCameras(){const devices=await navigator.mediaDevices.enumerateDevices();const cams=devices.filter(d=>d.kind==='videoinput');const select=$('camera-select'),chosen=select.value;select.innerHTML='';for(const [i,d] of cams.entries()){const o=document.createElement('option');o.value=d.deviceId;o.textContent=d.label||'Camera '+(i+1);select.append(o);}if(chosen&&cams.some(c=>c.deviceId===chosen))select.value=chosen;deviceId=select.value;}
function stopCamera(){cancelAnimationFrame(raf);stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;$('view-empty').hidden=false;overlayCtx.clearRect(0,0,overlay.width,overlay.height);$('camera-state').textContent='Camera off';$('live-chip').textContent='CAMERA OFF';start.disabled=false;capture.disabled=true;stop.disabled=true;captureAllowed=false;indicator('person-indicator','person-status','','Waiting for camera');indicator('steady-indicator','steady-status','','Waiting for camera');}
async function startCamera(){
 stopCamera();
 try{
  const [w,h]=$('resolution').value.split('x').map(Number);
  stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{deviceId:$('camera-select').value?{exact:$('camera-select').value}:undefined,width:{ideal:w},height:{ideal:h},frameRate:{ideal:30,max:30}}});
  video.srcObject=stream;await video.play();video.hidden=false;$('view-empty').hidden=true;
  $('camera-state').textContent='Camera active';$('live-chip').textContent='LIVE · AI CHECK';start.disabled=true;stop.disabled=false;
  await enumerateCameras();await loadAi();
  statusText('Camera is live. Keep the room still and step completely out of frame.','warn');
  raf=requestAnimationFrame(analyseLoop);
 }catch(e){
  stopCamera();
  const msg=e.name==='NotAllowedError'?'Camera permission was blocked. Allow camera access for AshSnap in Chrome site settings, then retry.':e.name==='NotFoundError'?'No camera was found. Connect a camera and retry.':e.name==='NotReadableError'?'The camera is busy in another app. Close apps using it and retry.':'Camera or AI startup failed: '+(e.message||e.name);
  statusText(msg,'bad');
 }
}
async function analyseLoop(now){
 if(!stream||!modelsReady)return;
 if(now-lastAnalysis>180){
  lastAnalysis=now;
  try{
   const bitmap=await createImageBitmap(video);
   const result=runModels(bitmap,true);
   latestMask=result.mask;
   const mask=result.mask;
   let foreground=1;
   if(mask?.data){let n=0;for(let i=0;i<mask.data.length;i++)if(mask.data[i]>128)n++;foreground=n/mask.data.length;}
   const empty=!!mask&&foreground<0.012;
   indicator('person-indicator','person-status',empty?'good':'bad',empty?'No person detected':'Person detected · step out of frame');
   const small=document.createElement('canvas');small.width=64;small.height=36;
   const ctx=small.getContext('2d',{willReadFrequently:true});ctx.drawImage(video,0,0,64,36);
   const pixels=ctx.getImageData(0,0,64,36).data;let diff=1;
   if(lastSmallFrame){let total=0;for(let i=0;i<pixels.length;i+=4)total+=(Math.abs(pixels[i]-lastSmallFrame[i])+Math.abs(pixels[i+1]-lastSmallFrame[i+1])+Math.abs(pixels[i+2]-lastSmallFrame[i+2]))/3;diff=total/(64*36*255);}
   lastSmallFrame=pixels;
   const stable=diff<0.025;stableFrames=stable?stableFrames+1:0;
   indicator('steady-indicator','steady-status',stableFrames>=5?'good':stable?'warn':'bad',stableFrames>=5?'View is steady':'Hold camera still');
   if(mask?.data)drawMask(mask);
   captureAllowed=empty&&stableFrames>=5&&modelsReady;
   capture.disabled=!captureAllowed;
   if(captureAllowed)statusText('Room looks empty and steady. You can capture now.','good');
   else if(!empty)statusText('Person detected. Step fully out of frame before capturing.','warn');
   else statusText('Keep the camera and room still while AshSnap checks stability.','warn');
  }catch(e){statusText('AI analysis failed: '+(e.message||e),'bad');}
 }
 raf=requestAnimationFrame(analyseLoop);
}
function drawMask(mask){
 const w=overlay.width=mask.w,h=overlay.height=mask.h;
 const image=overlayCtx.createImageData(w,h);
 for(let i=0;i<mask.data.length;i++){const v=mask.data[i];if(v>100){image.data[i*4]=174;image.data[i*4+1]=112;image.data[i*4+2]=255;image.data[i*4+3]=85;}}
 overlayCtx.putImageData(image,0,0);
}
function captureStill(){
 const c=document.createElement('canvas');c.width=video.videoWidth;c.height=video.videoHeight;
 c.getContext('2d',{alpha:false}).drawImage(video,0,0,c.width,c.height);
 return c;
}
capture.addEventListener('click',async()=>{
 if(!captureAllowed||!stream)return;
 capture.disabled=true;captureAllowed=false;
 const count=$('countdown');count.hidden=false;
 for(let n=3;n>0;n--){count.textContent=n;await new Promise(r=>setTimeout(r,900));if(!stream){count.hidden=true;return;}}
 count.hidden=true;
 // Recheck that the most recent segmentation still says the frame is empty.
 if(!latestMask?.data){statusText('No fresh AI result. Wait and try again.','bad');return;}
 let fg=0;for(let i=0;i<latestMask.data.length;i++)if(latestMask.data[i]>128)fg++;
 if(fg/latestMask.data.length>=0.012){statusText('A person was detected at capture time. Please step out and retry.','bad');return;}
 pendingImage=captureStill();$('current-still').width=pendingImage.width;$('current-still').height=pendingImage.height;
 $('current-still').getContext('2d').drawImage(pendingImage,0,0);
 save.disabled=false;retake.disabled=false;statusText('Capture ready for review. Check that the entire room is empty, then save it.','good');
 capture.disabled=!captureAllowed;
});
save.addEventListener('click',async()=>{
 if(!pendingImage)return;
 try{
  const dataUrl=pendingImage.toDataURL('image/jpeg',0.96);
  const track=stream?.getVideoTracks()[0];
  await chrome.storage.local.set({plate:{dataUrl,at:Date.now(),source:'capture-studio-v2',width:pendingImage.width,height:pendingImage.height,deviceId:track?.getSettings?.().deviceId||'',facingMode:track?.getSettings?.().facingMode||'user'}});
  showSaved({dataUrl});save.disabled=true;retake.disabled=true;statusText('Background saved locally. Keep the same camera position and lighting for your call.','good');
 }catch(e){statusText('Could not save background: '+(e.message||e),'bad');}
});
retake.addEventListener('click',()=>{pendingImage=null;save.disabled=true;retake.disabled=true;statusText('Capture discarded. Wait for the empty-room and stability checks, then capture again.','warn');});
start.addEventListener('click',startCamera);stop.addEventListener('click',stopCamera);
$('camera-select').addEventListener('change',()=>{if(stream)startCamera();});
$('resolution').addEventListener('change',()=>{if(stream)startCamera();});
$('mirror').addEventListener('change',()=>{video.style.transform=$('mirror').checked?'scaleX(-1)':'none';});
video.style.transform='scaleX(-1)';
window.addEventListener('pagehide',stopCamera);
