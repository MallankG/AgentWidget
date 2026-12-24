// Runs in the page. Watches it and reports only "working", "idle" or "unknown".
import type { WebAgentKind } from "@agentwidget/protocol";
import { chatKey, isChatSwitch } from "./chatkey.ts";
import { DETECTORS } from "./detect/index.ts";
import type { Activity, Detected } from "./detect/types.ts";
import type { Observe } from "./messages.ts";

const THROTTLE_MS = 250;
/** Catches anything the observer misses. The browser slows this in background tabs, which is fine. */
const RECHECK_MS = 5_000;
/** While working, say so this often, so the service worker can tell a frozen tab from a busy one. */
const HEARTBEAT_MS = 30_000;
/** After moving to another chat, wait for the page to swap its contents before judging it. */
const SWITCH_SETTLE_MS = 1_000;
/** "Growing" means changes in at least 6 of the last 10 half-seconds. */
const BUCKET_MS = 500;
const BUCKETS = 10;
const GROWING_BUCKETS = 6;

export interface MonitorOptions {
  agent: WebAgentKind;
  doc: Document;
  /** Returns the current path. A function, because single-page apps change it. */
  path: () => string;
  instance: string;
  /** Resolves false when the message did not arrive, so it is sent again. */
  send: (message: Observe) => Promise<boolean>;
}

export function startMonitor({ agent, doc, path, instance, send }: MonitorOptions): () => void {
  const detector = DETECTORS[agent];
  let stopped = false;
  let key = chatKey(agent, path());
  let chat = 0;
  let last: { detected: Detected; chat: number; at: number } | null = null;
  let checkedAt = 0;
  let holdUntil = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let changedAt = Date.now();
  let buckets: number[] = [];
  let stopWasShown = false;

  function activity(now: number): Activity {
    buckets = buckets.filter((b) => b > now / BUCKET_MS - BUCKETS);
    return { quietMs: now - changedAt, growing: buckets.length >= GROWING_BUCKETS };
  }

  function schedule(ms: number): void {
    timer ??= setTimeout(() => { timer = null; check(); }, ms);
  }

  function check(): void {
    if (stopped) return;
    const now = Date.now();
    checkedAt = now;
    const nextKey = chatKey(agent, path());
    if (isChatSwitch(key, nextKey)) {
      chat += 1;
      holdUntil = now + SWITCH_SETTLE_MS;
      buckets = [];
      changedAt = now;
    }
    key = nextKey;
    if (now < holdUntil) return schedule(holdUntil - now);
    const stopIsShown = detector.stopShown?.(doc) ?? false;
    if (stopIsShown && !stopWasShown) changedAt = now;
    stopWasShown = stopIsShown;
    const { state: detected } = detector.detect(doc, activity(now));
    const same = last !== null && last.detected === detected && last.chat === chat;
    if (same && !(detected === "working" && now - last!.at >= HEARTBEAT_MS)) return;
    last = { detected, chat, at: now };
    const sent = last;
    void send({ kind: "observe", v: 1, agent, instance, chat, detected }).then((ok) => {
      if (!ok && last === sent) last = null;
    });
  }

  function onMutations(records: MutationRecord[]): void {
    const now = Date.now();
    // Only whether a reply area changed. What it says is never read.
    const inReply = records.some((r) => {
      if (r.type === "attributes" || (r.type === "childList" && r.addedNodes.length === 0)) return false;
      const el = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
      return !!el?.closest(detector.replyArea);
    });
    if (inReply) {
      changedAt = now;
      const bucket = Math.floor(now / BUCKET_MS);
      if (buckets[buckets.length - 1] !== bucket) buckets.push(bucket);
    }
    // Check at once when we can: timers run late in background tabs, observers do not.
    if (now - checkedAt >= THROTTLE_MS) check();
    else schedule(THROTTLE_MS - (now - checkedAt));
  }

  const observer = new MutationObserver(onMutations);
  observer.observe(doc, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: [
      "class", "hidden", "inert", "aria-label", "aria-hidden", "contenteditable", "data-testid", "data-stop-generating",
      "data-is-streaming", "data-message-streaming", "fonticon", "data-mat-icon-name", "d",
    ],
  });
  const recheck = setInterval(check, RECHECK_MS);
  // Coming back with the Back button restores this page as it was, without a new start.
  const onShow = (e: Event): void => {
    if ((e as PageTransitionEvent).persisted) { last = null; check(); }
  };
  doc.defaultView?.addEventListener("pageshow", onShow);
  check();

  return () => {
    stopped = true;
    observer.disconnect();
    clearInterval(recheck);
    if (timer !== null) clearTimeout(timer);
    doc.defaultView?.removeEventListener("pageshow", onShow);
  };
}
