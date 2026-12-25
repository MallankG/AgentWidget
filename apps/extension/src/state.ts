// The state of one web chat over time. Pure: time comes in as an argument.
import type { WebAgentKind, WebSession, WebState } from "@agentwidget/protocol";
import type { Detected } from "./detect/types.ts";

/** A reply must look finished for this long. Hides short gaps, for example between tool calls. */
export const DONE_AFTER_MS = 2_000;
/** The page must look unfamiliar for this long. Hides re-renders and slow loads. */
export const UNKNOWN_AFTER_MS = 3_000;
/** A working page reports at least once a minute. Silent longer: frozen or crashed. */
export const STALE_AFTER_MS = 180_000;

export interface Tracked {
  tabId: number;
  agent: WebAgentKind;
  title: string;
  state: WebState;
  since: number;
  instance: string;
  chat: number;
  /** Last message from the page. */
  seenAt: number;
  /** When the running reply began. Null when none is running. Kept while the state is unknown. */
  turnSince: number | null;
  /** A change we have seen but do not trust yet. */
  pending: { to: "idle" | "unknown"; at: number } | null;
}

export interface Observation {
  tabId: number;
  agent: WebAgentKind;
  title: string;
  instance: string;
  chat: number;
  detected: Detected;
}

export function observe(prev: Tracked | undefined, o: Observation, now: number): Tracked {
  const base = { tabId: o.tabId, agent: o.agent, title: o.title, instance: o.instance, chat: o.chat, seenAt: now };
  // New page, reload or another chat: whatever ran before is not this chat's, so never "done".
  if (!prev || prev.agent !== o.agent || prev.instance !== o.instance || prev.chat !== o.chat) {
    return { ...base, state: o.detected, since: now, turnSince: o.detected === "working" ? now : null, pending: null };
  }
  const next: Tracked = { ...prev, ...base };
  switch (o.detected) {
    case "working":
      next.pending = null;
      next.turnSince ??= now;
      if (next.state !== "working") {
        next.state = "working";
        next.since = next.turnSince;
      }
      return next;
    case "idle":
      if (next.turnSince !== null) {
        if (next.pending?.to !== "idle") next.pending = { to: "idle", at: now };
        return next;
      }
      next.pending = null;
      if (next.state === "unknown") {
        next.state = "idle";
        next.since = now;
      }
      return next;
    case "unknown":
      if (next.state === "unknown") next.pending = null;
      else if (next.pending?.to !== "unknown") next.pending = { to: "unknown", at: now };
      return next;
  }
}

/** When `settle` next has something to do, or null. */
export function dueAt(s: Tracked): number | null {
  if (s.pending) return s.pending.at + (s.pending.to === "idle" ? DONE_AFTER_MS : UNKNOWN_AFTER_MS);
  return s.state === "working" ? s.seenAt + STALE_AFTER_MS : null;
}

/** Applies changes that have waited long enough. `viewed`: the user is looking at this tab. */
export function settle(s: Tracked, now: number, viewed: boolean): { session: Tracked; finished: boolean } {
  const due = dueAt(s);
  if (due === null || now < due) return { session: s, finished: false };
  if (s.pending?.to === "idle") {
    return {
      session: { ...s, state: viewed ? "idle" : "done", since: s.pending.at, turnSince: null, pending: null },
      finished: !viewed,
    };
  }
  // Unfamiliar page, or a silent one. The turn stays open: if the page comes back idle, it finished.
  return { session: { ...s, state: "unknown", since: s.pending?.at ?? now, pending: null }, finished: false };
}

/** The user looked at the tab, so "done" has served its purpose. */
export function view(s: Tracked, now: number): Tracked {
  return s.state === "done" ? { ...s, state: "idle", since: now } : s;
}

const ORDER: Record<WebState, number> = { done: 0, working: 1, idle: 2, unknown: 3 };

/** What the popup and the desktop app get. Most urgent first, then newest. */
export function toWebSessions(all: Iterable<Tracked>): WebSession[] {
  return [...all]
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.since - a.since || a.tabId - b.tabId)
    .map(({ tabId, agent, title, state, since }) => ({ tabId, agent, title, state, since }));
}
