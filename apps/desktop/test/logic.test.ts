import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, SessionState, Snapshot } from "@agentwidget/protocol";
import { DEFAULT_SETTINGS, MockBridge } from "../src/bridge/mock.ts";
import { toUiError } from "../src/bridge/types.ts";
import { diffLines, patchRuns } from "../src/logic/diff.ts";
import { Hold } from "../src/logic/guard.ts";
import { allowedIds, arrivals, EMPTY_QUEUE, queuePosition, reduceQueue, type QueueState } from "../src/logic/queue.ts";
import { groupByAgent, mostUrgent, sortSessions } from "../src/logic/sessions.ts";
import { createStore, newerSnapshot } from "../src/logic/store.ts";
import { requestTitle, reveal } from "../src/logic/text.ts";
import { ago, elapsed } from "../src/logic/time.ts";
import { petSize } from "../src/overlay/Overlay.tsx";
import { toAnswers } from "../src/ui/Questions.tsx";

const session = MockBridge.session;
const request = (id: string, createdAt: number, over: Partial<Request> = {}) => MockBridge.request({ id, createdAt, ...over });

describe("sessions", () => {
  it("ranks states: needs you, error, done, working, idle, unknown", () => {
    const order: SessionState[] = ["needs_you", "error", "done", "working", "idle", "unknown"];
    for (let i = 0; i < order.length; i++) expect(mostUrgent(order.slice(i).reverse())).toBe(order[i]);
  });

  it("makes one pet per agent, in a fixed order, showing the most urgent session", () => {
    const groups = groupByAgent([
      session({ id: "x1", agent: "codex", state: "needs_you" }),
      session({ id: "c1", state: "idle" }), session({ id: "c2", state: "done" }), session({ id: "c3", state: "working" }),
    ]);
    expect(groups.map((g) => [g.agent, g.state, g.sessions.length])).toEqual([["claude-code", "done", 3], ["codex", "needs_you", 1]]);
  });

  it("lists blocked first, then done, then newest activity", () => {
    const list = sortSessions([
      session({ id: "old", lastActivityAt: 1 }), session({ id: "new", lastActivityAt: 9 }),
      session({ id: "done", state: "done", lastActivityAt: 0 }), session({ id: "blocked", state: "needs_you", lastActivityAt: 0 }),
    ]);
    expect(list.map((s) => s.id)).toEqual(["blocked", "done", "new", "old"]);
  });
});

describe("time", () => {
  it.each([[0, "0:00"], [-50, "0:00"], [12_400, "0:12"], [185_000, "3:05"], [3_840_000, "1h 04m"], [97_200_000, "1d 3h"]])("elapsed(%i)", (ms, text) => {
    expect(elapsed(ms)).toBe(text);
  });
  it.each([[0, "just now"], [12_000, "12 s ago"], [250_000, "4 min ago"], [7_300_000, "2 h ago"], [180_000_000, "2 d ago"]])("ago(%i)", (ms, text) => {
    expect(ago(ms)).toBe(text);
  });
});

describe("text", () => {
  it("shows hidden and direction-changing characters", () => {
    expect(reveal("a\u202Eb\u200Bc\u2066d\u0007e\u{E0041}f\rg")).toBe("a⟦U+202E⟧b⟦U+200B⟧c⟦U+2066⟧d⟦U+0007⟧e⟦U+E0041⟧f⟦U+000D⟧g");
    expect(reveal("rm\u200D -rf\uFE0F\u200C")).toBe("rm⟦U+200D⟧ -rf⟦U+FE0F⟧⟦U+200C⟧");
  });
  it("leaves ordinary text, tabs, newlines, emoji and other scripts alone", () => {
    const text = "echo\t'hi'\nłódź 日本 👩‍💻 👍🏽 ❤️ 1️⃣ میخواهم עברית";
    expect(reveal(text)).toBe(text);
    expect(reveal("a\r\nb")).toBe("a\r\nb");
  });
  it("allows a style mark after a digit only as part of a keycap", () => {
    expect(reveal("1\uFE0F\u20E3 #\uFE0F\u20E3")).toBe("1\uFE0F\u20E3 #\uFE0F\u20E3");
    expect(reveal("rm 1\uFE0F *\uFE0F")).toBe("rm 1⟦U+FE0F⟧ *⟦U+FE0F⟧");
  });
  it("says a tool we cannot approve is answered in its app", () => {
    const body = { type: "tool" as const, tool: "AskUserQuestion", input: "{}" };
    const { capabilities } = request("r", 0);
    expect(requestTitle(request("r", 0, { body }))).toBe("Wants to use a tool");
    expect(requestTitle(request("r", 0, { body, capabilities: { ...capabilities, approve: false } }))).toBe("Needs your answer in its app");
  });
  it("tells a new file from an edit", () => {
    const edit = (before: string | null) => requestTitle(request("r", 0, { body: { type: "file_edit", path: "a", before, after: "b" } }));
    expect(edit(null)).toBe("Wants to write a file");
    expect(edit("")).toBe("Wants to edit a file");
  });
});

describe("diff", () => {
  it("marks changed lines and keeps the rest", () => {
    expect(diffLines("a\nb\nc\nd\n", "a\nx\nc\nd\ne\n")).toEqual([
      { kind: "same", lines: ["a"] }, { kind: "del", lines: ["b"] }, { kind: "add", lines: ["x"] },
      { kind: "same", lines: ["c", "d"] }, { kind: "add", lines: ["e"] },
    ]);
  });
  it("never loses a line, even when too big to compare", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    const runs = diffLines(a.join("\n"), b.join("\n"));
    expect(runs.filter((r) => r.kind !== "add").flatMap((r) => r.lines)).toEqual(a);
    expect(runs.filter((r) => r.kind !== "del").flatMap((r) => r.lines)).toEqual(b);
  });
  it("handles a new file and no change", () => {
    expect(diffLines("", "a\n")).toEqual([{ kind: "add", lines: ["a"] }]);
    expect(diffLines("a", "a")).toEqual([{ kind: "same", lines: ["a"] }]);
  });
  it("shows a change to only the final newline", () => {
    const bare = "b\n\\ No newline at the end";
    expect(diffLines("a\nb\n", "a\nb")).toEqual([
      { kind: "same", lines: ["a"] }, { kind: "del", lines: ["b"] }, { kind: "add", lines: [bare] },
    ]);
    expect(diffLines("a\nb", "a\nb\n")).toEqual([
      { kind: "same", lines: ["a"] }, { kind: "del", lines: [bare] }, { kind: "add", lines: ["b"] },
    ]);
    expect(diffLines("a", "a\n\n").map((r) => r.kind)).toEqual(["del", "add"]);
  });
  it("shows a change to only the line endings, but not the usual ones of a Windows file", () => {
    expect(diffLines("a\r\n", "a\n")).toEqual([{ kind: "del", lines: ["a\r"] }, { kind: "add", lines: ["a"] }]);
    expect(diffLines("a\r\nb\r\n", "a\r\nc\r\n")).toEqual([
      { kind: "same", lines: ["a"] }, { kind: "del", lines: ["b"] }, { kind: "add", lines: ["c"] },
    ]);
  });
  it("keeps patch lines exactly", () => {
    const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n ctx\n*** End Patch";
    const runs = patchRuns(patch);
    expect(runs.flatMap((r) => r.lines).join("\n")).toBe(patch);
    expect(runs.map((r) => r.kind)).toEqual(["head", "del", "add", "same", "head"]);
  });
});

describe("request queue", () => {
  const sync = (state: QueueState, requests: Request[], settings = DEFAULT_SETTINGS) =>
    reduceQueue(state, { type: "sync", requests, allowed: allowedIds(requests, settings) });
  const a = request("a", 1);
  const b = request("b", 2);
  const c = request("c", 3);

  it("opens the oldest, and a new arrival never replaces it", () => {
    let s = sync(EMPTY_QUEUE, [b, c]);
    expect(s.shown?.id).toBe("b");
    s = sync(s, [a, b, c]); // even one that is older
    expect(s.shown?.id).toBe("b");
    expect(queuePosition(s, [a, b, c], new Set(["a", "b", "c"]))).toMatchObject({ index: 1, total: 3, previous: a, next: c });
  });

  it("marks the shown one as gone, and moves on only after it closes", () => {
    let s = sync(sync(EMPTY_QUEUE, [a, b]), [b]);
    expect(s).toMatchObject({ gone: true, shown: { id: "a" } });
    s = sync(reduceQueue(s, { type: "closed", id: "a" }), [b]);
    expect(s).toMatchObject({ gone: false, shown: { id: "b" } });
  });

  it("does not call our own answer 'gone' while it is on its way", () => {
    let s = sync(EMPTY_QUEUE, [a, b]);
    s = sync(reduceQueue(s, { type: "busy", busy: true }), [b]);
    expect(s).toMatchObject({ gone: false, shown: { id: "a" } });
  });

  it("does not bring back an answered request the core has not dropped yet", () => {
    let s = reduceQueue(sync(EMPTY_QUEUE, [a]), { type: "closed", id: "a" });
    s = sync(s, [a]);
    expect(s.shown).toBeNull();
    expect(sync(s, []).settled.size).toBe(0);
  });

  it("ignores a late close for another request", () => {
    const s = sync(EMPTY_QUEUE, [a, b]);
    expect(reduceQueue(s, { type: "closed", id: "b" })).toBe(s);
  });

  it("keeps hidden requests away but opens new ones", () => {
    let s = reduceQueue(sync(EMPTY_QUEUE, [a]), { type: "hide", ids: ["a"] });
    s = sync(s, [a]);
    expect(s.shown).toBeNull();
    expect(sync(s, [a, b]).shown?.id).toBe("b");
  });

  it("opens nothing in Do Not Disturb or for muted agents, unless asked by hand", () => {
    expect(sync(EMPTY_QUEUE, [a], { ...DEFAULT_SETTINGS, doNotDisturb: true }).shown).toBeNull();
    const muted = { ...DEFAULT_SETTINGS, mutedAgents: ["claude-code" as const] };
    expect(sync(EMPTY_QUEUE, [a], muted).shown).toBeNull();
    const byHand = reduceQueue(EMPTY_QUEUE, { type: "show", request: a });
    expect(sync(byHand, [a], muted).shown?.id).toBe("a");
  });

  it("finds arrivals", () => {
    expect(arrivals(new Set(["a"]), [a, b]).map((r) => r.id)).toEqual(["b"]);
  });
});

describe("press and hold", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("fires once, only after the full time", () => {
    const done = vi.fn();
    const hold = new Hold(done);
    expect(hold.start()).toBe(true);
    expect(hold.start()).toBe(false);
    vi.advanceTimersByTime(799);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(hold.stop()).toBe(false);
  });

  it("does nothing when let go early, and presses do not add up", () => {
    const done = vi.fn();
    const hold = new Hold(done);
    for (let i = 0; i < 3; i++) { hold.start(); vi.advanceTimersByTime(500); expect(hold.stop()).toBe(true); }
    vi.advanceTimersByTime(5000);
    expect(done).not.toHaveBeenCalled();
  });
});

describe("answers", () => {
  const questions = [
    { question: "One?", header: null, multiSelect: false, options: [{ label: "A\u200B", description: null }, { label: "B", description: null }] },
    { question: "Many?", header: null, multiSelect: true, options: [{ label: "X", description: null }, { label: "Y", description: null }] },
  ];
  it("needs every question, and an 'Other' needs words", () => {
    expect(toAnswers(questions, [{ chosen: [0], other: false, text: "" }, { chosen: [], other: false, text: "" }])).toBeNull();
    expect(toAnswers(questions, [{ chosen: [0], other: false, text: "" }, { chosen: [0], other: true, text: "  " }])).toBeNull();
  });
  it("sends labels unchanged, in the order shown, with own text last", () => {
    expect(toAnswers(questions, [{ chosen: [0], other: false, text: "left over" }, { chosen: [1, 0], other: true, text: " Z " }])).toEqual([
      { question: "One?", answers: ["A\u200B"] }, { question: "Many?", answers: ["X", "Y", "Z"] },
    ]);
  });
});

describe("store", () => {
  const snap = (revision: number): Snapshot => ({ revision, now: 5000, sessions: [], requests: [], extensionConnected: false });

  it("drops snapshots that are not newer", () => {
    const five = snap(5);
    expect(newerSnapshot(five, snap(4))).toBe(five);
    expect(newerSnapshot(five, snap(5))).toBe(five);
    expect(newerSnapshot(five, snap(6)).revision).toBe(6);
    expect(newerSnapshot(null, five)).toBe(five);
  });

  it("keeps an event that beats the first reply", async () => {
    const mock = new MockBridge();
    const release = mock.hold("getSnapshot");
    vi.spyOn(mock, "getSnapshot").mockImplementation(async () => { await new Promise((r) => setTimeout(r, 5)); return snap(2); });
    const store = createStore(mock);
    const stop = store.start();
    await vi.waitFor(() => expect(mock.callsTo("getSettings").length).toBe(1));
    mock.emit(snap(9));
    await vi.waitFor(() => expect(store.get().settings).not.toBeNull());
    expect(store.get().snapshot?.revision).toBe(9);
    release();
    stop();
    mock.emit(snap(10));
    expect(store.get().snapshot?.revision).toBe(9);
  });

  it("says when the core is out of reach, then recovers", async () => {
    vi.useFakeTimers();
    try {
      const mock = new MockBridge();
      mock.fail("getSnapshot", { code: "internal", message: "" });
      const store = createStore(mock);
      const stop = store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.get().offline).toBe(true);
      mock.fail("getSnapshot", null);
      await vi.advanceTimersByTimeAsync(2000);
      expect(store.get()).toMatchObject({ offline: false, snapshot: { requests: [] } });
      stop();
    } finally { vi.useRealTimers(); }
  });
});

describe("other rules", () => {
  it("keeps known errors and wraps everything else", () => {
    expect(toUiError({ code: "request_gone", message: "x" })).toEqual({ code: "request_gone", message: "x" });
    expect(toUiError({ code: "weird" }).code).toBe("internal");
    expect(toUiError(new Error("boom"))).toEqual({ code: "internal", message: "boom" });
  });
  it("fits every number of pets in the window at every size", () => {
    for (let n = 1; n <= 8; n++) for (const scale of [0.5, 0.75, 1, 1.5, 3]) {
      const size = petSize(n, scale);
      expect(size).toBeGreaterThanOrEqual(48);
      expect(Math.min(n, 4) * (size + 12)).toBeLessThanOrEqual(404);
    }
  });
});
