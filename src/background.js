import { SITE_PATTERNS } from './shared/protocol.js';

// Keyboard shortcut: works from any Chrome tab, so it reaches every open call
// tab (you may be looking at slides while the call is in another tab).
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-vanish') return;
  const tabs = await chrome.tabs.query({ url: SITE_PATTERNS });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { cmd: 'toggle' }).catch(() => {});
  }
});
