// Shared by the popup and the options page. Text only ever goes in through textContent.
import type { AgentKind, SessionState } from "@agentwidget/protocol";
import type { LinkStatus } from "./native.ts";
import { drawPet } from "./pets.ts";
import { SITES } from "./sites.ts";
import type { Choose } from "./messages.ts";
import { readActive, type Settings, type SwitchId } from "./store.ts";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export const STATE_TEXT: Record<SessionState, string> = {
  needs_you: "Needs you", error: "Error", done: "Done", working: "Working", idle: "Idle", unknown: "Unknown",
};

/** Each state has its own shape as well as its own colour. */
const STATE_ICON: Record<SessionState, string> = {
  needs_you: "M8 2v7M8 12.5v.5",
  error: "M4 4l8 8M12 4l-8 8",
  done: "M3 8.5l3.5 3.5L13 4.5",
  working: "M3 8h.01M8 8h.01M13 8h.01",
  idle: "M5.5 3.5v9M10.5 3.5v9",
  unknown: "M5.5 6a2.5 2.5 0 1 1 3.6 2.2C8.3 8.7 8 9 8 10M8 13v.01",
};

export function stateIcon(state: SessionState): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "state-icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", STATE_ICON[state]);
  svg.append(path);
  return svg;
}

export function pet(agent: AgentKind, state: SessionState): HTMLElement {
  const box = el("span", "pet");
  box.setAttribute("aria-hidden", "true");
  drawPet(box, agent, state);
  return box;
}

/** "8s", "3m", "2h", "4d". Only full units, so it never shows more precision than we have. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export const LINK_TEXT: Record<LinkStatus, string> = {
  off: "Off. Web chats still work without it.",
  connecting: "Connecting to the desktop app…",
  connected: "Connected to the desktop app.",
  not_installed: "Desktop app not found. Install it, or open it once to finish setup.",
  not_running: "Desktop app isn't running. It connects on its own when you open it.",
};

export interface Switch {
  id: SwitchId;
  label: string;
  reason: string;
  permission: chrome.permissions.Permissions;
  read(s: Settings): boolean;
}

export const SITE_SWITCHES: readonly Switch[] = SITES.map((site) => ({
  id: site.agent,
  label: site.name,
  reason: site.reason,
  permission: { origins: [site.pattern] },
  read: (s) => s.sites[site.agent],
}));
export const DESKTOP_SWITCH: Switch = {
  id: "desktop",
  label: "AgentWidget desktop app",
  reason: "Needs permission to talk to the desktop app on this computer. Shows your web chats there, and local agents here.",
  permission: { permissions: ["nativeMessaging"] },
  read: (s) => s.desktop,
};
export const NOTIFY_SWITCH: Switch = {
  id: "notify",
  label: "Notify me when a chat is done",
  reason: "Needs permission to show notifications. Only for chats you are not looking at.",
  permission: { permissions: ["notifications"] },
  read: (s) => s.notifyDone,
};

/** Adds switches to a list and keeps them in step with settings and browser permissions. */
export function mountSwitches(into: HTMLElement, switches: readonly Switch[]): void {
  /** Switches whose own change is still being saved. Drawing an older answer would flip them back. */
  const changing = new Map<HTMLInputElement, number>();
  const inputs = switches.map((sw) => {
    const row = el("li", "switch");
    const input = el("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.id = `sw-${sw.id}`;
    const label = el("label", "", sw.label);
    label.htmlFor = input.id;
    const reason = el("p", "reason", sw.reason);
    reason.id = `${input.id}-why`;
    input.setAttribute("aria-describedby", reason.id);
    const words = el("div", "switch-words");
    words.append(label, reason);
    row.append(words, input);
    into.append(row);
    input.addEventListener("change", () => {
      changing.set(input, (changing.get(input) ?? 0) + 1);
      void toggle(sw, input.checked).catch(() => undefined).then(() => {
        changing.set(input, changing.get(input)! - 1);
        return refresh();
      });
    });
    return [sw, input] as const;
  });

  const save = (sw: Switch, on: boolean): Promise<unknown> =>
    chrome.runtime.sendMessage({ kind: "choose", v: 1, id: sw.id, on } satisfies Choose);

  async function toggle(sw: Switch, wanted: boolean): Promise<void> {
    // Both calls must start right here, in the click. The browser only allows a permission question
    // straight after one, and its prompt can close the popup: by then the choice is already handed
    // to the service worker. A switch without its permission has no effect, so this order is safe.
    const saved = save(sw, wanted);
    if (!wanted) {
      const removed = chrome.permissions.remove(sw.permission).catch(() => false);
      await saved;
      await removed;
      return;
    }
    const granted = await chrome.permissions.request(sw.permission).catch(() => false);
    await saved;
    if (!granted) await save(sw, false);
  }

  let latest = 0;
  async function refresh(): Promise<void> {
    const mine = ++latest;
    const now = await readActive();
    if (mine !== latest) return; // a newer read is on its way
    for (const [sw, input] of inputs) if (!changing.get(input)) input.checked = sw.read(now);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) void refresh();
  });
  chrome.permissions.onAdded.addListener(() => void refresh());
  chrome.permissions.onRemoved.addListener(() => void refresh());
  void refresh();
}
