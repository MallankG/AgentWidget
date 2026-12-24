import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NativeOut, WebSession } from "@agentwidget/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWER_WITHIN_MS, backoffMs, NativeLink, parseNativeIn, type LinkStatus, type NativeEvent } from "../src/native.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "../../../fixtures/protocol", name), "utf8"));
const session = {
  id: "claude-code:1", agent: "claude-code", title: "wayfare", cwd: "/home/me/wayfare", state: "needs_you", step: "npm test",
  startedAt: 5, turnStartedAt: null, lastActivityAt: 9,
  capabilities: { approve: true, deny: true, denyWithNote: true, answerQuestions: true, open: true },
};
const web: WebSession = { tabId: 12, agent: "chatgpt-web", title: "Trip ideas", state: "working", since: 1 };

describe("parseNativeIn", () => {
  it("reads the shared fixtures, and nothing that is not for the extension", () => {
    const messages = fixture("server-messages.json") as { kind: string }[];
    expect(messages.map((m) => m.kind)).toEqual(expect.arrayContaining(["reply", "web_snapshot", "focus_tab"]));
    for (const m of messages) expect(parseNativeIn(m)?.kind ?? null).toBe(m.kind === "reply" ? null : m.kind);
    expect(parseNativeIn({ kind: "desktop_closed", more: 1 })).toEqual({ kind: "desktop_closed" });
  });
  it("keeps only what the popup shows: no folder and no way to approve", () => {
    expect(parseNativeIn({ kind: "web_snapshot", revision: 1, sessions: [session] })).toEqual({
      kind: "web_snapshot",
      sessions: [{ id: "claude-code:1", agent: "claude-code", title: "wayfare", state: "needs_you", step: "npm test", startedAt: 5, turnStartedAt: null }],
    });
  });
  it("drops web chats and broken entries but keeps the rest", () => {
    const sessions = [null, 1, {}, { ...session, agent: "chatgpt-web" }, { ...session, state: "approve" }, { ...session, agent: "toString" }, { ...session, title: 4 }, session];
    const event = parseNativeIn({ kind: "web_snapshot", revision: 1, sessions });
    expect(event?.kind === "web_snapshot" && event.sessions.length).toBe(1);
  });
  it("limits size", () => {
    const event = parseNativeIn({ kind: "web_snapshot", revision: 1, sessions: Array(500).fill({ ...session, title: "x".repeat(9999) }) });
    if (event?.kind !== "web_snapshot") throw new Error("not parsed");
    expect(event.sessions).toHaveLength(200);
    expect(event.sessions[0]!.title).toHaveLength(300);
  });
  it.each([
    null, "x", 3, [], {}, { kind: "answer", requestId: "1" }, { kind: "focus_tab" }, { kind: "focus_tab", tabId: "1" },
    { kind: "focus_tab", tabId: -1 }, { kind: "focus_tab", tabId: 1.5 }, { kind: "web_snapshot", revision: 1 }, { kind: "web_snapshot", sessions: [] },
  ])("rejects %j", (message) => expect(parseNativeIn(message)).toBeNull());
});

it("backs off from 1 s to 60 s", () => {
  expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);
});

describe("NativeLink", () => {
  class Port {
    sent: NativeOut[] = [];
    closed = false;
    #message: ((m: unknown) => void)[] = [];
    #gone: (() => void)[] = [];
    postMessage(m: NativeOut) { if (this.closed) throw new Error("closed"); this.sent.push(structuredClone(m)); }
    disconnect() { this.closed = true; }
    onMessage = { addListener: (fn: (m: unknown) => void) => void this.#message.push(fn) };
    onDisconnect = { addListener: (fn: () => void) => void this.#gone.push(fn) };
    say(m: unknown) { for (const fn of this.#message) fn(m); }
    die() { this.closed = true; for (const fn of this.#gone) fn(); }
  }
  let ports: Port[], statuses: LinkStatus[], events: NativeEvent[], waits: number[], error: string | undefined, link: NativeLink;
  const port = () => ports.at(-1)!;
  const snapshot = { kind: "web_snapshot", revision: 1, sessions: [] };

  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.useFakeTimers();
    ports = []; statuses = []; events = []; waits = []; error = undefined;
    link = new NativeLink({
      connect: () => { const p = new Port(); ports.push(p); return p; },
      lastError: () => error,
      onStatus: (s) => statuses.push(s),
      onEvent: (e) => events.push(e),
      schedule: (at) => waits.push(at - 100),
      now: () => 100,
    });
  });

  it("says hello, then sends the full list, then only changes", () => {
    link.start([web]);
    expect(port().sent).toEqual([{ kind: "web_hello", v: 1 }, { kind: "web_sessions", sessions: [web] }]);
    link.update([web]);
    expect(port().sent).toHaveLength(2);
    link.update([]);
    expect(port().sent.at(-1)).toEqual({ kind: "web_sessions", sessions: [] });
  });
  it("matches the shared client fixture", () => {
    const [, hello, list] = fixture("client-messages.json") as [unknown, NativeOut, Extract<NativeOut, { kind: "web_sessions" }>];
    link.start(list.sessions);
    expect(port().sent).toEqual([hello, list]);
  });
  it("is connected only after a valid message", () => {
    link.start([]);
    expect(link.status).toBe("connecting");
    port().say({ kind: "nonsense" });
    expect(link.status).toBe("connecting");
    port().say(snapshot);
    expect(link.status).toBe("connected");
    expect(events).toHaveLength(1);
  });
  it("waits longer each time a host dies at once, and starts over after a good connection", () => {
    link.start([web]);
    port().die();
    for (let i = 0; i < 7; i++) { link.retry(); port().die(); }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    link.retry();
    port().say(snapshot);
    port().die();
    expect(waits.at(-1)).toBe(1000);
    link.retry();
    expect(port().sent).toHaveLength(2); // hello and the full list again
  });
  it("tells a missing app from one that is not running", () => {
    error = "Specified native messaging host not found.";
    link.start([]); port().die();
    expect(link.status).toBe("not_installed");
    error = "Native host has exited.";
    link.retry(); port().die();
    expect(link.status).toBe("not_running");
    expect(statuses).toEqual(["connecting", "not_installed", "not_running"]);
  });
  it("says not running when the helper is up but silent, and recovers on the same port", () => {
    link.start([]);
    vi.advanceTimersByTime(ANSWER_WITHIN_MS - 1);
    expect(link.status).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(link.status).toBe("not_running");
    expect(port().closed).toBe(false);
    port().say(snapshot);
    vi.advanceTimersByTime(ANSWER_WITHIN_MS * 2);
    expect(link.status).toBe("connected");
    link.stop();
    vi.advanceTimersByTime(ANSWER_WITHIN_MS * 2);
    expect(link.status).toBe("off");
    expect(ports).toHaveLength(1);
  });
  it("follows the desktop app as it closes and opens, on the same port", () => {
    link.start([]);
    port().say({ kind: "desktop_closed" });
    expect(link.status).toBe("not_running");
    port().say(snapshot);
    port().say({ kind: "desktop_closed" });
    expect(link.status).toBe("not_running");
    port().say({ kind: "focus_tab", tabId: 1 }); // only a snapshot means connected
    expect(link.status).toBe("not_running");
    link.update([web]);
    expect(port().sent.at(-1)).toEqual({ kind: "web_sessions", sessions: [web] });
    port().say(snapshot);
    expect(link.status).toBe("connected");
    expect(statuses).toEqual(["connecting", "not_running", "connected", "not_running", "connected"]);
    expect([ports.length, port().closed, waits]).toEqual([1, false, []]);
  });
  it("still backs off when a helper says the app is closed and then dies", () => {
    link.start([]);
    for (let i = 0; i < 3; i++) { port().say({ kind: "desktop_closed" }); port().die(); link.retry(); }
    expect(waits).toEqual([1000, 2000, 4000]);
  });
  it("never opens a second port, and stops for good", () => {
    link.start([]); link.retry();
    expect(ports).toHaveLength(1);
    link.stop();
    expect(port().closed).toBe(true);
    port().die(); port().say(snapshot);
    expect(waits).toEqual([]);
    expect(events).toEqual([]);
    expect(link.status).toBe("off");
  });
  it("survives a port that closes while sending", () => {
    link.start([]);
    port().closed = true;
    expect(() => link.update([web])).not.toThrow();
  });
  it("keeps the back-off when the service worker restarts", () => {
    link.resume([], 5, "not_running");
    expect(ports).toHaveLength(0);
    link.retry(); port().die();
    expect(waits).toEqual([32_000]);
  });
  it("handles connect throwing, as it does without the permission", () => {
    const l = new NativeLink({
      connect: () => { throw new Error("no"); }, lastError: () => undefined, onStatus: () => {}, onEvent: () => {},
      schedule: (at) => waits.push(at), now: () => 0,
    });
    l.start([]);
    expect(l.status).toBe("not_running");
    expect(waits).toEqual([1000]);
  });
});
