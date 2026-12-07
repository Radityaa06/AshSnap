// The models, loaded straight into the content script's world. Used when a
// site blocks the hidden model frame (WhatsApp Web does, through its
// cross-origin isolation headers). Slower for the page than the frame, because
// the models then share the call's main thread.
export { loadModels, runModels } from './models.js';
