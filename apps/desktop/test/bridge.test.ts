import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const listen = vi.hoisted(() => vi.fn());
const startDragging = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ startDragging }) }));

import { MockBridge, SAMPLE_AGENTS } from "../src/bridge/mock.ts";
import { createTauriBridge } from "../src/bridge/tauri.ts";
import type { Bridge } from "../src/bridge/types.ts";

describe("TauriBridge", () => {
  let bridge: Bridge;
  beforeEach(() => { invoke.mockReset().mockResolvedValue("reply"); listen.mockReset(); bridge = createTauriBridge(); });

  // Names and arguments exactly as in docs/ARCHITECTURE.md.
  const cases: [string, (b: Bridge) => Promise<unknown>, string, unknown?][] = [
    ["getSnapshot", (b) => b.getSnapshot(), "get_snapshot"],
    ["answerRequest", (b) => b.answerRequest("r1", { type: "deny", note: "n" }), "answer_request", { requestId: "r1", answer: { type: "deny", note: "n" } }],
    ["markSeen", (b) => b.markSeen("s"), "mark_seen", { sessionId: "s" }],
    ["openSession", (b) => b.openSession("s"), "open_session", { sessionId: "s" }],
    ["getSettings", (b) => b.getSettings(), "get_settings"],
    ["updateSettings", (b) => b.updateSettings({ sound: true }), "update_settings", { patch: { sound: true } }],
    ["detectAgents", (b) => b.detectAgents(), "detect_agents"],
    ["previewConnect", (b) => b.previewConnect("codex"), "preview_connect", { agent: "codex" }],
    ["previewDisconnect", (b) => b.previewDisconnect("codex"), "preview_disconnect", { agent: "codex" }],
    ["connectAgent", (b) => b.connectAgent("codex", "h"), "connect_agent", { agent: "codex", previewHash: "h" }],
    ["disconnectAgent", (b) => b.disconnectAgent("codex", "h"), "disconnect_agent", { agent: "codex", previewHash: "h" }],
    ["sendTestRequest", (b) => b.sendTestRequest(), "send_test_request"],
    ["setHitRegions", (b) => b.setHitRegions([{ x: 1, y: 2, width: 3, height: 4 }]), "set_hit_regions", { regions: [{ x: 1, y: 2, width: 3, height: 4 }] }],
    ["beginTextInput", (b) => b.beginTextInput(), "begin_text_input"],
    ["endTextInput", (b) => b.endTextInput(), "end_text_input"],
    ["openPanel", (b) => b.openPanel("setup"), "open_panel", { page: "setup" }],
  ];
  it.each(cases)("%s", async (_, call, command, args) => {
    await expect(call(bridge)).resolves.toBe("reply");
    expect(invoke.mock.calls).toEqual([args === undefined ? [command] : [command, args]]);
  });

  it("covers every command in the architecture", async () => {
    const { readFileSync } = await import("node:fs");
    const doc = readFileSync("../../docs/ARCHITECTURE.md", "utf8").split("## Tauri commands")[1]!;
    const all = [...doc.matchAll(/^\| (.*?) \|/gm)].flatMap((row) => [...row[1]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!));
    expect(cases.map((c) => c[2]).sort()).toEqual(all.sort());
  });

  it("passes on event payloads and rejections", async () => {
    listen.mockResolvedValue(() => {});
    const seen = vi.fn();
    await bridge.onSnapshot(seen);
    await bridge.onSettings(seen);
    expect(listen.mock.calls.map((c) => c[0])).toEqual(["snapshot", "settings"]);
    listen.mock.calls[0]![1]({ payload: { revision: 3 } });
    expect(seen).toHaveBeenCalledWith({ revision: 3 });
    invoke.mockRejectedValue({ code: "request_gone", message: "" });
    await expect(bridge.answerRequest("x", { type: "allow_once" })).rejects.toMatchObject({ code: "request_gone" });
    await bridge.startDragging();
    expect(startDragging).toHaveBeenCalled();
  });
});

describe("MockBridge", () => {
  it("answers once, then says the request is gone", async () => {
    const mock = new MockBridge();
    const { id, sessionId } = mock.addRequest();
    await mock.answerRequest(id, { type: "allow_once" });
    const snapshot = await mock.getSnapshot();
    expect(snapshot.requests).toEqual([]);
    expect(snapshot.sessions.find((s) => s.id === sessionId)?.state).toBe("working");
    await expect(mock.answerRequest(id, { type: "allow_once" })).rejects.toMatchObject({ code: "request_gone" });
  });

  it("refuses a change made from an old preview", async () => {
    const mock = new MockBridge();
    mock.agents = SAMPLE_AGENTS;
    const { previewHash } = await mock.previewConnect("codex");
    mock.configs.codex = '{"changed": true}';
    await expect(mock.connectAgent("codex", previewHash)).rejects.toMatchObject({ code: "config_changed" });
    const again = await mock.previewConnect("codex");
    await expect(mock.connectAgent("codex", again.previewHash)).resolves.toMatchObject({ status: "connected" });
  });
});
