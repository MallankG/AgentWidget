import type { Request, Settings } from "@agentwidget/protocol";
import { oldestFirst } from "./sessions.ts";

/**
 * Which request the bubble shows. The rule that matters most: once a request is
 * on screen, nothing but the user (or that request ending) replaces it.
 */
export interface QueueState {
  /** Kept as an object so the bubble can still say what happened after it ends. */
  shown: Request | null;
  /** Opened by hand, so mute and Do Not Disturb do not close it. */
  manual: boolean;
  /** The shown request is no longer waiting. */
  gone: boolean;
  /** An answer is on its way, or its result is on screen: leave the bubble alone. */
  busy: boolean;
  /** Answered here. The core may take a moment to drop them. */
  settled: ReadonlySet<string>;
  /** Put away by the user for now. */
  hidden: ReadonlySet<string>;
}

export const EMPTY_QUEUE: QueueState = {
  shown: null, manual: false, gone: false, busy: false, settled: new Set(), hidden: new Set(),
};

export type QueueEvent =
  | { type: "sync"; requests: readonly Request[]; allowed: ReadonlySet<string> }
  | { type: "show"; request: Request }
  | { type: "busy"; busy: boolean }
  | { type: "closed"; id: string }
  | { type: "hide"; ids: readonly string[] };

/** Requests that may open a bubble by themselves. */
export function allowedIds(requests: readonly Request[], settings: Settings): Set<string> {
  if (settings.doNotDisturb) return new Set();
  return new Set(requests.filter((r) => !settings.mutedAgents.includes(r.agent)).map((r) => r.id));
}

export function reduceQueue(state: QueueState, event: QueueEvent): QueueState {
  switch (event.type) {
    case "show":
      return state.busy ? state : { ...state, shown: event.request, manual: true, gone: false };
    case "busy":
      return state.busy === event.busy ? state : { ...state, busy: event.busy };
    case "closed":
      return state.shown?.id !== event.id ? state
        : { ...state, shown: null, manual: false, gone: false, busy: false, settled: new Set(state.settled).add(event.id) };
    case "hide":
      return { ...state, shown: null, manual: false, gone: false, busy: false, hidden: new Set([...state.hidden, ...event.ids]) };
    case "sync": {
      const live = new Set(event.requests.map((r) => r.id));
      const keep = (ids: ReadonlySet<string>) => [...ids].every((id) => live.has(id))
        ? ids : new Set([...ids].filter((id) => live.has(id)));
      const next = { ...state, settled: keep(state.settled), hidden: keep(state.hidden) };
      if (next.shown && !next.busy) {
        const { id } = next.shown;
        if (!live.has(id)) next.gone = true;
        else if (!next.manual && !event.allowed.has(id)) next.shown = null;
      }
      if (!next.shown) {
        next.gone = false;
        next.shown = oldestFirst(event.requests).find((r) =>
          event.allowed.has(r.id) && !next.settled.has(r.id) && !next.hidden.has(r.id)) ?? null;
        next.manual = false;
      }
      return next;
    }
  }
}

/** "1 of 3" and its neighbours. Counts everything still waiting, plus the one on screen. */
export function queuePosition(state: QueueState, requests: readonly Request[], allowed: ReadonlySet<string>) {
  const { shown } = state;
  const waiting = oldestFirst(requests).filter((r) =>
    r.id === shown?.id || (allowed.has(r.id) && !state.settled.has(r.id)));
  if (shown && !waiting.some((r) => r.id === shown.id)) {
    waiting.push(shown);
    waiting.splice(0, waiting.length, ...oldestFirst(waiting));
  }
  const index = waiting.findIndex((r) => r.id === shown?.id);
  return { index, total: waiting.length, previous: waiting[index - 1] ?? null, next: waiting[index + 1] ?? null };
}

/** Requests that were not there before, for sound and announcements. */
export function arrivals(before: ReadonlySet<string>, requests: readonly Request[]): Request[] {
  return requests.filter((r) => !before.has(r.id));
}
