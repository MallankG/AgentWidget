import { describe, expect, it } from "vitest";
import type { Detected } from "../src/detect/types.ts";
import { DONE_AFTER_MS, dueAt, observe, settle, STALE_AFTER_MS, toWebSessions, UNKNOWN_AFTER_MS, view, type Observation, type Tracked } from "../src/state.ts";

const at = (detected: Detected, more: Partial<Observation> = {}): Observation =>
  ({ tabId: 1, agent: "chatgpt-web", title: "T", instance: "a", chat: 0, detected, ...more });

/** Feeds [time, what the page showed] and returns the session at `end`. */
function play(steps: [number, Observation][], end: number, viewed = false): Tracked {
  let s: Tracked | undefined;
  for (const [t, o] of steps) {
    if (s) s = settle(s, t, viewed).session;
    s = observe(s, o, t);
  }
  return settle(s!, end, viewed).session;
}

describe("working to done", () => {
  it("is done after staying idle, counted from when the reply ended", () => {
    const steps: [number, Observation][] = [[0, at("working")], [5000, at("idle")]];
    expect(play(steps, 5000 + DONE_AFTER_MS - 1)).toMatchObject({ state: "working", since: 0 });
    expect(play(steps, 5000 + DONE_AFTER_MS)).toMatchObject({ state: "done", since: 5000, turnSince: null });
  });
  it("does not flicker over a short gap", () => {
    const s = play([[0, at("working")], [5000, at("idle")], [5000 + DONE_AFTER_MS - 1, at("working")]], 60_000);
    expect(s).toMatchObject({ state: "working", since: 0, pending: null });
  });
  it("does not restart the wait when idle is reported again", () => {
    expect(play([[0, at("working")], [5000, at("idle")], [6500, at("idle")]], 7000).state).toBe("done");
  });
  it("reports finished once, and not when the user is watching", () => {
    const s = observe(observe(undefined, at("working"), 0), at("idle"), 10);
    const first = settle(s, 5000, false);
    expect(first.finished).toBe(true);
    expect(settle(first.session, 9000, false).finished).toBe(false);
    expect(settle(s, 5000, true)).toMatchObject({ finished: false, session: { state: "idle" } });
  });
  it("goes from done to idle when viewed, and to working on the next reply", () => {
    const done = play([[0, at("working")], [10, at("idle")]], 5000);
    expect(view(done, 9000)).toMatchObject({ state: "idle", since: 9000 });
    expect(observe(done, at("working"), 9000)).toMatchObject({ state: "working", since: 9000 });
    expect(observe(done, at("idle"), 9000).state).toBe("done");
  });
  it("viewing does nothing to other states", () => {
    const s = observe(undefined, at("working"), 0);
    expect(view(s, 5)).toBe(s);
  });
});

describe("not a finished reply", () => {
  it.each([["reload", { instance: "b" }], ["another chat", { chat: 1 }], ["another site", { agent: "claude-web" as const }]])(
    "%s starts over", (_name, more) => {
      const s = play([[0, at("working")], [10, at("idle", more)]], 60_000);
      expect(s).toMatchObject({ state: "idle", since: 10 });
    });
  it("a wait that began before switching chats is dropped", () => {
    expect(play([[0, at("working")], [100, at("idle")], [600, at("idle", { chat: 1 })]], 60_000).state).toBe("idle");
  });
  it("a chat that was only ever idle never becomes done", () => {
    expect(play([[0, at("idle")], [10, at("idle")]], 60_000).state).toBe("idle");
  });
});

describe("unknown", () => {
  it("shows at once for a page never understood, then clears", () => {
    expect(observe(undefined, at("unknown"), 0).state).toBe("unknown");
    expect(play([[0, at("unknown")], [100, at("idle")]], 200)).toMatchObject({ state: "idle", since: 100 });
  });
  it("needs a moment on a page that was understood", () => {
    const steps: [number, Observation][] = [[0, at("idle")], [100, at("unknown")]];
    expect(play(steps, 100 + UNKNOWN_AFTER_MS - 1).state).toBe("idle");
    expect(play(steps, 100 + UNKNOWN_AFTER_MS).state).toBe("unknown");
    expect(play([...steps, [500, at("idle")]], 60_000).state).toBe("idle");
  });
  it("remembers the running reply while unknown", () => {
    const lost: [number, Observation][] = [[0, at("working")], [100, at("unknown")], [9000, at("unknown")]];
    expect(play(lost, 9000).state).toBe("unknown");
    expect(play([...lost, [9500, at("working")]], 9600)).toMatchObject({ state: "working", since: 0 });
    expect(play([...lost, [9500, at("idle")]], 9500 + DONE_AFTER_MS).state).toBe("done");
  });
  it("takes over when a working page goes silent", () => {
    const s = observe(undefined, at("working"), 0);
    expect(settle(s, STALE_AFTER_MS - 1, false).session.state).toBe("working");
    expect(settle(s, STALE_AFTER_MS, false)).toMatchObject({ finished: false, session: { state: "unknown" } });
    expect(settle(observe(s, at("working"), 60_000), STALE_AFTER_MS, false).session.state).toBe("working");
  });
});

describe("dueAt", () => {
  it("asks for no wake-up when nothing can change", () => {
    expect(dueAt(observe(undefined, at("idle"), 0))).toBeNull();
    expect(dueAt(observe(undefined, at("unknown"), 0))).toBeNull();
    expect(dueAt(observe(undefined, at("working"), 7))).toBe(7 + STALE_AFTER_MS);
  });
});

it("lists done first, then working, and only the shared fields", () => {
  const make = (tabId: number, state: Tracked["state"], since: number): Tracked =>
    ({ ...observe(undefined, at("idle", { tabId }), since), state });
  const list = toWebSessions([make(1, "idle", 1), make(2, "working", 1), make(3, "done", 1), make(4, "working", 9), make(5, "unknown", 1)]);
  expect(list.map((s) => s.tabId)).toEqual([3, 4, 2, 1, 5]);
  expect(Object.keys(list[0]!).sort()).toEqual(["agent", "since", "state", "tabId", "title"]);
});
