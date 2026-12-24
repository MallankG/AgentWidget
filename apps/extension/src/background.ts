import { NATIVE_HOST_NAME, type WebAgentKind } from "@agentwidget/protocol";
import { parseChoose, parseObserve } from "./messages.ts";
import { NativeLink, type LinkStatus, type LocalSession, type NativePort } from "./native.ts";
import { SITES, siteFor, siteForUrl } from "./sites.ts";
import { dueAt, observe, settle, toWebSessions, view as markSeen, type Tracked } from "./state.ts";
import { readActive, saveSwitch, type Settings, type View } from "./store.ts";
import { cleanTitle } from "./title.ts";

const CONTENT_FILE = "content.js";
const DONE_COLOR = "#2f7d4f";
/** The browser does not run alarms sooner than this. */
const MIN_ALARM_MS = 30_000;

// ---- state ----
// Kept in memory, copied to chrome.storage.session on every change, and read back once when the
// browser restarts this worker. Changes are made synchronously after `ready`, so none are lost.

const sessions = new Map<number, Tracked>();
let local: LocalSession[] = [];
let active: Settings | null = null;
/** Set while waiting to connect to the desktop app again. */
interface Retry { at: number; attempt: number; status: LinkStatus }
let nativeRetry: Retry | null = null;
let savedJson = "";

interface Saved { sessions: Tracked[]; nativeRetry: Retry | null }

const ready: Promise<void> = (async () => {
  const { saved } = await chrome.storage.session.get<{ saved?: Saved }>("saved");
  for (const s of saved?.sessions ?? []) sessions.set(s.tabId, s);
  nativeRetry = saved?.nativeRetry ?? null;
  // Tabs may have closed or moved on while this worker was asleep.
  const tabs = new Map((await chrome.tabs.query({})).map((t) => [t.id, t]));
  for (const s of sessions.values()) if (!stillOn(s, tabs.get(s.tabId))) sessions.delete(s.tabId);
  await applySettings(saved === undefined);
  await advance();
})();
ready.catch((e: unknown) => console.error("AgentWidget could not start", e));

/** Runs a handler once the state is loaded. Must be called synchronously from the event. */
const on = (fn: () => void | Promise<void>): void => {
  void ready.then(fn).catch((e: unknown) => console.error("AgentWidget", e));
};

function stillOn(s: Tracked, tab: chrome.tabs.Tab | undefined): boolean {
  // The address is only visible on sites the user turned on, so "hidden" means it left.
  return !!tab && siteForUrl(tab.url)?.agent === s.agent;
}

function commit(): void {
  const web = toWebSessions(sessions.values());
  const view: View = { web, desktop: { status: link.status, sessions: local } };
  const saved: Saved = { sessions: [...sessions.values()], nativeRetry };
  const json = JSON.stringify([view, saved]);
  if (json !== savedJson) {
    savedJson = json;
    void chrome.storage.session.set({ view, saved });
    const done = web.filter((s) => s.state === "done").length;
    void chrome.action.setBadgeText({ text: done === 0 ? "" : String(done) });
    void chrome.action.setBadgeBackgroundColor({ color: DONE_COLOR });
    void chrome.action.setTitle({ title: done === 0 ? "AgentWidget" : `AgentWidget: ${done} done` });
    link.update(web);
  }
  plan();
}

// ---- time ----

let timer: ReturnType<typeof setTimeout> | undefined;
let alarmAt = 0;

/** Wakes us when the next thing is due. The timer is exact; the alarm survives a sleeping worker. */
function plan(): void {
  const times = [...sessions.values()].map(dueAt).filter((t) => t !== null);
  if (nativeRetry) times.push(nativeRetry.at);
  clearTimeout(timer);
  if (times.length === 0) {
    if (alarmAt !== 0) void chrome.alarms.clear("tick");
    alarmAt = 0;
    return;
  }
  const now = Date.now();
  const next = Math.min(...times);
  timer = setTimeout(() => on(advance), Math.max(0, next - now));
  const when = Math.max(next, now + MIN_ALARM_MS);
  // Moving it a little on every message would be needless work.
  if (alarmAt < now || Math.abs(when - alarmAt) > 5_000) {
    alarmAt = when;
    void chrome.alarms.create("tick", { when });
  }
}

async function advance(): Promise<void> {
  const seen = await viewedTab();
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    const { session, finished } = settle(s, now, s.tabId === seen);
    sessions.set(s.tabId, session);
    if (finished) notifyDone(session);
  }
  if (nativeRetry && nativeRetry.at <= now) {
    nativeRetry = null;
    link.retry();
  }
  commit();
}

// ---- tabs ----

/** The tab the user is looking at: active, in the focused window. */
async function viewedTab(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined) return null;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  return win?.focused ? tab.id : null;
}

async function markViewed(): Promise<void> {
  const tabId = await viewedTab();
  const s = tabId === null ? undefined : sessions.get(tabId);
  if (!s) return;
  sessions.set(s.tabId, markSeen(s, Date.now()));
  commit();
}

function forget(tabId: number): void {
  if (sessions.delete(tabId)) commit();
}

/** Only for tabs we track, whoever asks. */
async function focusTab(tabId: number): Promise<void> {
  if (!sessions.has(tabId)) return;
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  await markViewed();
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const choice = parseChoose(message, sender, chrome.runtime.id);
  if (choice) {
    // Saving changes chrome.storage.local, which applies it.
    void saveSwitch(choice.id, choice.on).then(() => sendResponse(true), () => sendResponse(false));
    return true; // answered later
  }
  const parsed = parseObserve(message, sender, chrome.runtime.id);
  if (!parsed) return false;
  sendResponse(true);
  const { tabId, observe: o } = parsed;
  on(() => {
    if (!active?.sites[o.agent]) return;
    sessions.set(tabId, observe(sessions.get(tabId), { ...o, tabId, title: cleanTitle(o.agent, sender.tab?.title) }, Date.now()));
    commit();
  });
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => on(() => forget(tabId)));
chrome.tabs.onReplaced.addListener((_added, removed) => on(() => forget(removed)));
chrome.tabs.onUpdated.addListener((tabId, change, tab) => on(() => {
  const s = sessions.get(tabId);
  if (!s) return;
  if (!stillOn(s, tab)) return forget(tabId);
  let next = s;
  if (change.title !== undefined) next = { ...next, title: cleanTitle(s.agent, change.title) };
  // The browser put the tab to sleep: nothing runs there, so we know nothing.
  if (change.discarded && s.state === "working") next = { ...next, state: "unknown", since: Date.now(), pending: null };
  if (next === s) return;
  sessions.set(tabId, next);
  commit();
}));
chrome.tabs.onActivated.addListener(() => on(markViewed));
chrome.windows.onFocusChanged.addListener(() => on(markViewed));
chrome.alarms.onAlarm.addListener(() => on(async () => { alarmAt = 0; await advance(); }));

// ---- desktop app ----

const link = new NativeLink({
  connect: () => chrome.runtime.connectNative(NATIVE_HOST_NAME) as unknown as NativePort,
  lastError: () => chrome.runtime.lastError?.message,
  onStatus: (status) => {
    if (status !== "connected") local = [];
    commit();
  },
  onEvent: (event) => {
    if (event.kind === "focus_tab") on(() => focusTab(event.tabId));
    // At once, not through on(): a late snapshot must not put agents back after the app closed.
    // Closing itself is handled by onStatus.
    if (event.kind === "web_snapshot") {
      local = event.sessions;
      commit();
    }
  },
  schedule: (at, attempt) => { nativeRetry = { at, attempt, status: link.status }; commit(); },
  now: () => Date.now(),
});

// ---- settings and permissions ----

const scriptId = (agent: WebAgentKind): string => `site-${agent}`;
let applying: Promise<void> = Promise.resolve();

/** Makes the browser match the settings: content scripts, tabs and the desktop link. */
function applySettings(injectAll = false): Promise<void> {
  applying = applying.catch(() => undefined).then(() => apply(injectAll));
  return applying;
}

async function apply(injectAll: boolean): Promise<void> {
  const now = await readActive();
  active = now;
  const registered = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
  for (const site of SITES) {
    const { agent, pattern } = site;
    const id = scriptId(agent);
    if (now.sites[agent]) {
      if (!registered.has(id)) {
        await chrome.scripting.registerContentScripts([{ id, matches: [pattern], js: [CONTENT_FILE], runAt: "document_idle" }]);
      }
      // Tabs that were already open do not get the script by themselves.
      if (injectAll || !registered.has(id)) await injectOpenTabs(pattern);
    } else {
      if (registered.has(id)) await chrome.scripting.unregisterContentScripts({ ids: [id] });
      for (const s of [...sessions.values()]) {
        if (s.agent !== agent) continue;
        sessions.delete(s.tabId);
        void chrome.tabs.sendMessage(s.tabId, { kind: "stop", v: 1 }).catch(() => undefined);
      }
    }
  }
  if (now.desktop && link.status === "off") {
    const web = toWebSessions(sessions.values());
    if (nativeRetry) link.resume(web, nativeRetry.attempt, nativeRetry.status);
    else link.start(web);
  } else if (!now.desktop && link.status !== "off") {
    nativeRetry = null;
    link.stop();
  }
  commit();
}

async function injectOpenTabs(pattern: string): Promise<void> {
  for (const tab of await chrome.tabs.query({ url: pattern })) {
    if (tab.id === undefined || tab.discarded) continue;
    // An error page or a tab that is just closing. It gets the script when it next loads.
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [CONTENT_FILE] }).catch(() => undefined);
  }
}

chrome.permissions.onAdded.addListener(() => on(() => applySettings()));
chrome.permissions.onRemoved.addListener(() => on(() => applySettings()));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) on(() => applySettings());
});
// Listening is enough: starting this worker sets everything up.
chrome.runtime.onStartup.addListener(() => undefined);
chrome.runtime.onInstalled.addListener(() => undefined);

// ---- notifications (off unless the user turns them on) ----

function notifyDone(s: Tracked): void {
  if (!active?.notifyDone) return;
  chrome.notifications?.create(`done-${s.tabId}`, {
    type: "basic", iconUrl: "icons/128.png", title: `${siteFor(s.agent).name} is done`, message: s.title,
  });
}
// The API is only there once the user has allowed notifications, which can be after this runs.
let listening = false;
function listenForClicks(): void {
  if (listening || !chrome.notifications) return;
  listening = true;
  chrome.notifications.onClicked.addListener((id) => on(async () => {
    const tabId = /^done-(\d+)$/.exec(id)?.[1];
    if (tabId === undefined) return;
    chrome.notifications.clear(id);
    await focusTab(Number(tabId));
  }));
}
listenForClicks();
chrome.permissions.onAdded.addListener(listenForClicks);
