import { describe, expect, it } from "vitest";
import { isStop, parseChoose, parseObserve, type Sender } from "../src/messages.ts";
import { siteForUrl } from "../src/sites.ts";

const ID = "magfkpfkoipobfhpjnliaoeacnjieifg";
const good = { kind: "observe", v: 1, agent: "claude-web", instance: "abc-1", chat: 0, detected: "working" };
const from: Sender = { id: ID, origin: "https://claude.ai", url: "https://claude.ai/chat/1", frameId: 0, tab: { id: 7 } };

describe("messages from pages", () => {
  it("accepts a good one and keeps only known fields", () => {
    expect(parseObserve({ ...good, title: "secret", text: "x" }, from, ID)).toEqual({ tabId: 7, observe: good });
  });
  it.each<[string, Sender]>([
    ["another extension", { ...from, id: "x" }],
    ["no id", { ...from, id: undefined }],
    ["no tab", { ...from, tab: undefined }],
    ["a tab without an id", { ...from, tab: {} }],
    ["a negative tab id", { ...from, tab: { id: -1 } }],
    ["an iframe", { ...from, frameId: 3 }],
    ["another site we know", { ...from, url: "https://chatgpt.com/", origin: "https://chatgpt.com" }],
    ["an origin that differs from the address", { ...from, origin: "https://evil.example" }],
    ["an opaque origin", { ...from, origin: "null" }],
    ["http", { ...from, url: "http://claude.ai/chat/1", origin: "http://claude.ai" }],
    ["a look-alike host", { ...from, url: "https://claude.ai.evil.example/", origin: undefined }],
    ["a subdomain", { ...from, url: "https://x.claude.ai/", origin: undefined }],
    ["our own popup", { ...from, url: `chrome-extension://${ID}/popup/popup.html`, origin: undefined }],
    ["no address", { ...from, url: undefined }],
  ])("rejects %s", (_name, sender) => expect(parseObserve(good, sender, ID)).toBeNull());
  it.each<[string, unknown]>([
    ["null", null], ["a string", "observe"], ["an array", []], ["another kind", { ...good, kind: "approve" }],
    ["another version", { ...good, v: 2 }], ["an unknown agent", { ...good, agent: "codex" }],
    ["a made-up state", { ...good, detected: "done" }], ["a missing state", { ...good, detected: undefined }],
    ["a long instance", { ...good, instance: "a".repeat(65) }], ["an odd instance", { ...good, instance: "<b>" }],
    ["a text chat number", { ...good, chat: "0" }], ["a fractional chat number", { ...good, chat: 0.5 }],
  ])("rejects %s", (_name, message) => expect(parseObserve(message, from, ID)).toBeNull());
});

describe("switches", () => {
  const choose = { kind: "choose", v: 1, id: "claude-web", on: true };
  const page: Sender = { id: ID, origin: `chrome-extension://${ID}`, url: `chrome-extension://${ID}/popup/popup.html` };
  it("come from our own pages, in a popup or a tab", () => {
    expect(parseChoose({ ...choose, more: 1 }, page, ID)).toEqual(choose);
    expect(parseChoose({ ...choose, id: "desktop", on: false }, { ...page, tab: { id: 3 }, frameId: 0 }, ID)?.on).toBe(false);
  });
  it("never come from a web page's content script", () => {
    expect(parseChoose(choose, from, ID)).toBeNull();
    expect(parseChoose(choose, { ...page, origin: undefined }, ID)).toBeNull();
    expect(parseChoose(choose, { ...page, id: "x" }, ID)).toBeNull();
  });
  it.each([null, "choose", { ...choose, id: "approve" }, { ...choose, id: undefined }, { ...choose, on: 1 }, { ...choose, v: 2 }, { ...choose, kind: "answer" }])(
    "rejects %j", (message) => expect(parseChoose(message, page, ID)).toBeNull());
});

describe("messages to pages", () => {
  it("only obeys our own service worker", () => {
    const stop = { kind: "stop", v: 1 };
    expect(isStop(stop, { id: ID }, ID)).toBe(true);
    expect(isStop(stop, { id: "other" }, ID)).toBe(false);
    expect(isStop(stop, { id: ID, tab: { id: 1 } }, ID)).toBe(false);
    expect(isStop({ kind: "go", v: 1 }, { id: ID }, ID)).toBe(false);
    expect(isStop(null, { id: ID }, ID)).toBe(false);
  });
});

it("matches sites by exact address", () => {
  expect(siteForUrl("https://gemini.google.com/app/1")?.agent).toBe("gemini-web");
  for (const url of [undefined, "", "about:blank", "https://chatgpt.com:8443/", "https://google.com/", "chrome://newtab"]) {
    expect(siteForUrl(url)).toBeNull();
  }
});
