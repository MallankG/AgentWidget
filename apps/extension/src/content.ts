import { isStop } from "./messages.ts";
import { startMonitor } from "./monitor.ts";
import { siteForUrl } from "./sites.ts";

// Kept on the isolated world's global, which the page cannot see. After an extension update or a
// second injection, the newer copy stops the older one instead of running twice.
const slot = globalThis as { __agentwidgetStop?: () => void };
slot.__agentwidgetStop?.();
delete slot.__agentwidgetStop;

const site = siteForUrl(location.href);
if (site && window === window.top) {
  const stopMonitor = startMonitor({
    agent: site.agent,
    doc: document,
    path: () => location.pathname,
    instance: crypto.randomUUID(),
    send: async (message) => {
      // The extension was removed or updated: this copy can never reach it again.
      if (!chrome.runtime?.id) { stop(); return true; }
      try {
        await chrome.runtime.sendMessage(message);
        return true;
      } catch {
        return false;
      }
    },
  });
  const onMessage = (message: unknown, sender: chrome.runtime.MessageSender): void => {
    if (isStop(message, sender, chrome.runtime.id)) stop();
  };
  function stop(): void {
    stopMonitor();
    try { chrome.runtime?.onMessage?.removeListener(onMessage); } catch { /* extension is gone */ }
    if (slot.__agentwidgetStop === stop) delete slot.__agentwidgetStop;
  }
  chrome.runtime.onMessage.addListener(onMessage);
  slot.__agentwidgetStop = stop;
}
