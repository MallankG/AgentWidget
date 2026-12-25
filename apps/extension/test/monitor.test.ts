import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { WebAgentKind } from "@agentwidget/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Observe } from "../src/messages.ts";
import { startMonitor } from "../src/monitor.ts";

let sent: Observe[], path: string, delivered: boolean, stop: () => void;
const states = (): string[] => sent.map((m) => `${m.chat}:${m.detected}`);

function start(agent: WebAgentKind, fixture: string, at = "/"): void {
  document.documentElement.innerHTML = readFileSync(join(import.meta.dirname, "fixtures", `${fixture}.html`), "utf8");
  path = at;
  stop = startMonitor({
    agent, doc: document, path: () => path, instance: "i",
    send: (m) => { sent.push(m); return Promise.resolve(delivered); },
  });
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const composer = () => document.querySelector("form, fieldset, .text-input-field")!;

beforeEach(() => { vi.useFakeTimers(); sent = []; delivered = true; });
afterEach(() => { stop(); vi.useRealTimers(); });

it("reports only changes, and nothing but the state", async () => {
  start("chatgpt-web", "chatgpt/idle", "/c/1");
  await wait(12_000);
  document.querySelector("[data-testid=send-button]")!.setAttribute("data-testid", "stop-button");
  await wait(1000);
  document.querySelector("[data-testid=stop-button]")!.remove();
  await wait(1000);
  expect(states()).toEqual(["0:idle", "0:working", "0:idle"]);
  expect(sent[0]).toEqual({ kind: "observe", v: 1, agent: "chatgpt-web", instance: "i", chat: 0, detected: "idle" });
});
it("reacts at once after a quiet time, without waiting for a timer", async () => {
  start("claude-web", "claude/idle", "/chat/1");
  await wait(1000);
  document.querySelector("[data-testid=chat-input-send]")!.setAttribute("data-testid", "chat-input-stop");
  await wait(0);
  expect(states()).toEqual(["0:idle", "0:working"]);
});
it("does little work during a burst of changes", async () => {
  start("chatgpt-web", "chatgpt/working", "/c/1");
  const spy = vi.spyOn(document, "querySelectorAll");
  await wait(1000);
  spy.mockClear();
  document.querySelector(".markdown")!.append("x");
  await wait(0);
  const perCheck = spy.mock.calls.length;
  spy.mockClear();
  for (let i = 0; i < 100; i++) { document.querySelector(".markdown")!.append("x"); await wait(10); }
  expect(spy.mock.calls.length).toBeLessThanOrEqual(perCheck * 5);
});
it("sends a sign of life while working, and none while idle", async () => {
  start("claude-web", "claude/working", "/chat/1");
  await wait(95_000);
  expect(states()).toEqual(["0:working", "0:working", "0:working", "0:working"]);
});
it("sends again when a message did not arrive", async () => {
  delivered = false;
  start("claude-web", "claude/idle", "/chat/1");
  await wait(0);
  delivered = true;
  await wait(11_000);
  expect(states()).toEqual(["0:idle", "0:idle"]);
});
it("counts moving to another chat as a new chat, after the page has settled", async () => {
  start("chatgpt-web", "chatgpt/working", "/c/1");
  path = "/c/2"; // The address changes first; the old Stop button is still there for a moment.
  document.body.append("x");
  await wait(300);
  document.querySelector("[data-testid=stop-button]")!.remove();
  await wait(3000);
  expect(states()).toEqual(["0:working", "1:idle"]);
});
it.each<[WebAgentKind, string, string[]]>([
  ["chatgpt-web", "chatgpt/working", ["/", "/c/WEB:1", "/c/2"]],
  ["claude-web", "claude/working", ["/new", "/chat/2"]],
  ["gemini-web", "gemini/working", ["/app", "/app/2"]],
])("a new %s chat that gets its address is still the same chat", async (agent, fixture, paths) => {
  start(agent, fixture, paths[0]);
  for (const p of paths.slice(1)) { path = p; await wait(6000); }
  expect(states()).toEqual(["0:working"]);
});
it("says unknown when text streams in but no signal is known", async () => {
  start("claude-web", "claude/idle", "/chat/1");
  const reply = document.querySelector(".font-claude-response")!;
  for (let i = 0; i < 60; i++) { reply.append("word "); await wait(100); }
  expect(states()).toEqual(["0:idle", "0:unknown"]);
  await wait(11_000);
  expect(states()).toEqual(["0:idle", "0:unknown", "0:idle"]);
});
it("typing a message or hovering does not look like a reply", async () => {
  start("claude-web", "claude/idle", "/chat/1");
  const reply = document.querySelector(".font-claude-response")!;
  for (let i = 0; i < 60; i++) {
    document.querySelector("[data-testid=chat-input]")!.append("a");
    reply.classList.toggle("hover");
    await wait(100);
  }
  expect(states()).toEqual(["0:idle"]);
});
it("gemini: a new question after a long pause is working, though the last reply is complete", async () => {
  start("gemini-web", "gemini/idle", "/app/1");
  await wait(300_000);
  document.querySelector("mat-icon")!.setAttribute("fonticon", "stop");
  await wait(1000);
  expect(states()).toEqual(["0:idle", "0:working"]);
});
it("gemini: a stop icon that sticks after the reply ends becomes idle", async () => {
  start("gemini-web", "gemini/working", "/app/1");
  await wait(5000);
  document.querySelector("message-content")!.append("end");
  document.querySelector(".response-footer")!.classList.add("complete");
  await wait(5000);
  expect(states()).toEqual(["0:working"]);
  await wait(11_000);
  expect(states()).toEqual(["0:working", "0:idle"]);
});
it("reports again when the page comes back from the Back button", async () => {
  start("claude-web", "claude/idle", "/chat/1");
  await wait(300);
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  window.dispatchEvent(event);
  expect(states()).toEqual(["0:idle", "0:idle"]);
});
it("stops completely", async () => {
  start("claude-web", "claude/working", "/chat/1");
  stop();
  composer().remove();
  await wait(120_000);
  expect(states()).toEqual(["0:working"]);
});
