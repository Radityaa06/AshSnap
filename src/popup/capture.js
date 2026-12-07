const $=id=>document.getElementById(id);
const video=$('preview'), status=$('status'), start=$('start'), capture=$('capture'), stop=$('stop');
let stream=null, busy=false;
function showSaved(plate){if(plate?.dataUrl){$('saved').src=plate.dataUrl;$('saved').hidden=false;$('empty').hidden=true;$('saved-state').textContent='Saved on this device';}else{$('saved').hidden=true;$('empty').hidden=false;$('saved-state').textContent='Not captured';}}
const {plate}=await chrome.storage.local.get('plate');showSaved(plate);
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.plate)showSaved(changes.plate.newValue);});
async function startCamera(){
 try{
  stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{width:{ideal:1280},height:{ideal:720},facingMode:'user'}});
  video.srcObject=stream;await video.play();capture.disabled=false;stop.disabled=false;start.disabled=true;
  status.textContent='Camera is live. Check framing, step out of view, then capture the empty room.';
 }catch(e){
  stream=null;
  status.textContent=e.name==='NotAllowedError'?'Camera permission was denied. In Chrome, allow Camera access for the AshSnap extension and retry.':
   e.name==='NotFoundError'?'No camera was found. Connect a camera and retry.':
   e.name==='NotReadableError'?'The camera is busy in another app. Close other apps using it and retry.':
   'Could not open camera: '+(e.message||e.name);
 }
}
function stopCamera(){stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;capture.disabled=true;stop.disabled=true;start.disabled=false;status.textContent='Camera stopped.';}
start.addEventListener('click',startCamera);stop.addEventListener('click',stopCamera);
capture.addEventListener('click',async()=>{
 if(!stream||busy||!video.videoWidth)return;
 busy=true;capture.disabled=true;status.textContent='Step fully out of frame. Capturing in 3 seconds...';
 await new Promise(r=>setTimeout(r,3000));
 try{
  if(!stream||!video.videoWidth)throw new Error('Camera stopped before capture.');
  const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
  const ctx=canvas.getContext('2d',{alpha:false});ctx.drawImage(video,0,0,canvas.width,canvas.height);
  const dataUrl=canvas.toDataURL('image/jpeg',0.95);
  await chrome.storage.local.set({plate:{dataUrl,at:Date.now(),source:'pre-call-capture-studio'}});
  showSaved({dataUrl});status.textContent='Background saved. Confirm the preview below, then use the same camera position and lighting in WhatsApp.';
 }catch(e){status.textContent=e.message||'Could not save the background.';}
 finally{busy=false;capture.disabled=!stream;}
});
window.addEventListener('pagehide',stopCamera);
