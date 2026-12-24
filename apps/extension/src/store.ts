// What is kept, and where. Settings are kept for good; the view only until the browser closes.
import type { WebAgentKind, WebSession } from "@agentwidget/protocol";
import type { LinkStatus, LocalSession } from "./native.ts";
import { SITES } from "./sites.ts";

/** chrome.storage.local. Each switch also needs the matching browser permission to take effect. */
export interface Settings {
  sites: Record<WebAgentKind, boolean>;
  desktop: boolean;
  notifyDone: boolean;
}
export const DEFAULT_SETTINGS: Settings = {
  sites: { "chatgpt-web": false, "claude-web": false, "gemini-web": false },
  desktop: false,
  notifyDone: false,
};

/** chrome.storage.session, written by the service worker and read by the popup. */
export interface View {
  web: WebSession[];
  desktop: { status: LinkStatus; sessions: LocalSession[] };
}
export const EMPTY_VIEW: View = { web: [], desktop: { status: "off", sessions: [] } };

export async function readSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get<{ settings?: Partial<Settings> }>("settings");
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    sites: { ...DEFAULT_SETTINGS.sites, ...settings?.sites },
  };
}

export type SwitchId = WebAgentKind | "desktop" | "notify";
export const SWITCH_IDS: readonly SwitchId[] = [...SITES.map((s) => s.agent), "desktop", "notify"];

export function withSwitch(s: Settings, id: SwitchId, on: boolean): Settings {
  if (id === "desktop") return { ...s, desktop: on };
  if (id === "notify") return { ...s, notifyDone: on };
  return { ...s, sites: { ...s.sites, [id]: on } };
}

let saving: Promise<void> = Promise.resolve();
/** Only the service worker saves settings, one change at a time. */
export function saveSwitch(id: SwitchId, on: boolean): Promise<void> {
  saving = saving.catch(() => undefined).then(async () => {
    await chrome.storage.local.set({ settings: withSwitch(await readSettings(), id, on) });
  });
  return saving;
}

const allowed = (p: chrome.permissions.Permissions): Promise<boolean> => chrome.permissions.contains(p);

/** What is really on: the user's switch and the browser's permission together. */
export async function readActive(): Promise<Settings> {
  const s = await readSettings();
  const sites = { ...s.sites };
  for (const site of SITES) sites[site.agent] &&= await allowed({ origins: [site.pattern] });
  return {
    sites,
    desktop: s.desktop && (await allowed({ permissions: ["nativeMessaging"] })),
    notifyDone: s.notifyDone && (await allowed({ permissions: ["notifications"] })),
  };
}

export async function readView(): Promise<View> {
  const { view } = await chrome.storage.session.get<{ view?: View }>("view");
  return view ?? EMPTY_VIEW;
}
