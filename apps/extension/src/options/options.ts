import { readView } from "../store.ts";
import { DESKTOP_SWITCH, LINK_TEXT, mountSwitches, NOTIFY_SWITCH, SITE_SWITCHES } from "../ui.ts";

const $ = (id: string): HTMLElement => document.getElementById(id)!;

async function refresh(): Promise<void> {
  $("desktop-status").textContent = LINK_TEXT[(await readView()).desktop.status];
}

mountSwitches($("sites"), SITE_SWITCHES);
mountSwitches($("alerts"), [NOTIFY_SWITCH]);
mountSwitches($("desktop"), [DESKTOP_SWITCH]);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.view) void refresh();
});
void refresh();
