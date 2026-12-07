export const DEFAULT_SETTINGS = {
  enabled: true,
  muteMic: true,
  speed: 1, // animation speed multiplier
  sensitivity: 0.5, // 0 = strict snap detection, 1 = loose
  debug: false,
};

export const SHORTCUT_HINT = 'Alt+Shift+V';

// Where Vanishify runs. The build writes this list into the manifest.
export const SITE_PATTERNS = [
  'https://web.whatsapp.com/*',
];

// DOM events used between the page-world hook and the extension-world content
// script. They are dispatched on a temporary <video> element (or on document
// for the mic events); a DOM element is the one thing both worlds can share.
export const EV = {
  wrap: 'vanishify:wrap', // hook -> content: please process element.srcObject
  ack: 'vanishify:ack', // content -> hook: I am here, wait for me
  wrapped: 'vanishify:wrapped', // content -> hook: element.srcObject is ready
  micOff: 'vanishify:mic-off', // content -> hook: silence the microphone
  micOn: 'vanishify:mic-on',
};
