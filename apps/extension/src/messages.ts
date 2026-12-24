import type { WebAgentKind } from "@agentwidget/protocol";
import type { Detected } from "./detect/types.ts";
import { siteForUrl } from "./sites.ts";
import { SWITCH_IDS, type SwitchId } from "./store.ts";

/** Content script to service worker. Holds no page text at all; the title comes from the browser. */
export interface Observe {
  kind: "observe";
  v: 1;
  agent: WebAgentKind;
  /** Random per page load, so a reload starts fresh. */
  instance: string;
  /** Goes up each time the user moves to another chat in the same page. */
  chat: number;
  detected: Detected;
}
/** Popup or options page to service worker: the user moved a switch. */
export interface Choose { kind: "choose"; v: 1; id: SwitchId; on: boolean }
/** Service worker to content script. */
export interface Stop { kind: "stop"; v: 1 }

export interface Sender {
  id?: string;
  origin?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}

const DETECTED: readonly unknown[] = ["working", "idle", "unknown"];

/**
 * Checks a message from a page's content script. Returns null unless it came from our own
 * extension, from the top frame of a real tab, on the site it claims to be.
 */
export function parseObserve(message: unknown, sender: Sender, extensionId: string): { tabId: number; observe: Observe } | null {
  if (sender.id !== extensionId || sender.frameId !== 0) return null;
  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || !Number.isInteger(tabId) || tabId < 0) return null;
  if (typeof message !== "object" || message === null) return null;
  const m = message as Record<string, unknown>;
  if (m.kind !== "observe" || m.v !== 1) return null;
  if (typeof m.instance !== "string" || !/^[\w-]{1,64}$/.test(m.instance)) return null;
  if (typeof m.chat !== "number" || !Number.isInteger(m.chat) || m.chat < 0) return null;
  if (!DETECTED.includes(m.detected)) return null;
  const site = siteForUrl(sender.url);
  if (!site || site.agent !== m.agent) return null;
  if (sender.origin !== undefined && siteForUrl(sender.origin)?.agent !== site.agent) return null;
  return {
    tabId,
    observe: { kind: "observe", v: 1, agent: site.agent, instance: m.instance, chat: m.chat, detected: m.detected as Detected },
  };
}

export function isStop(message: unknown, sender: Sender, extensionId: string): boolean {
  const m = message as Partial<Stop> | null;
  return sender.id === extensionId && sender.tab === undefined && typeof m === "object" && m?.kind === "stop" && m.v === 1;
}

/** Checks a message from our own pages. A web page or its content script can never send one. */
export function parseChoose(message: unknown, sender: Sender, extensionId: string): Choose | null {
  if (sender.id !== extensionId || sender.origin !== `chrome-extension://${extensionId}`) return null;
  if (typeof message !== "object" || message === null) return null;
  const m = message as Record<string, unknown>;
  if (m.kind !== "choose" || m.v !== 1 || typeof m.on !== "boolean") return null;
  const id = SWITCH_IDS.find((known) => known === m.id);
  return id ? { kind: "choose", v: 1, id, on: m.on } : null;
}
