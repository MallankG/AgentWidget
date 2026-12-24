import { expect, it } from "vitest";
import { chatKey, isChatSwitch } from "../src/chatkey.ts";
import { cleanTitle } from "../src/title.ts";
import { elapsed } from "../src/ui.ts";

it.each([
  ["chatgpt-web", "Trip ideas", "Trip ideas"],
  ["chatgpt-web", "ChatGPT - Trip ideas", "Trip ideas"],
  ["chatgpt-web", "ChatGPT", "New chat"],
  ["chatgpt-web", undefined, "New chat"],
  ["claude-web", "Launch plan - Claude", "Launch plan"],
  ["claude-web", "Claude vs others - Claude", "Claude vs others"],
  ["gemini-web", "Compare phones - Google Gemini", "Compare phones"],
  ["gemini-web", "Google Gemini", "New chat"],
  ["claude-web", "a\u202Eb\u0000c\n d\u2066", "a b c d"],
  ["claude-web", "<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"], // shown as text
] as const)("%s %j", (agent, raw, want) => expect(cleanTitle(agent, raw)).toBe(want));
it("caps length without cutting an emoji in half", () => {
  const out = cleanTitle("claude-web", "😀".repeat(500));
  expect(Array.from(out)).toHaveLength(200);
  expect(out.endsWith("😀…")).toBe(true);
});
it("keeps joined emoji", () => expect(cleanTitle("claude-web", "👩‍💻 work")).toBe("👩‍💻 work"));

it("finds the chat in an address", () => {
  expect(chatKey("chatgpt-web", "/c/abc")).toBe("abc");
  expect(chatKey("chatgpt-web", "/g/g-p-1-name/c/abc")).toBe("abc");
  expect(chatKey("claude-web", "/chat/abc")).toBe("abc");
  expect(chatKey("gemini-web", "/u/1/app/abc")).toBe("abc");
  expect(chatKey("gemini-web", "/gem/writer/abc")).toBe("abc");
  for (const p of ["/", "/new", "/app", "/settings"]) expect(chatKey("gemini-web", p)).toBeNull();
});
it("knows a switch from a new chat getting its address", () => {
  expect(isChatSwitch("a", "b")).toBe(true);
  expect(isChatSwitch("a", null)).toBe(true);
  expect(isChatSwitch(null, "a")).toBe(false);
  expect(isChatSwitch("a", "a")).toBe(false);
});
it("shows whole units of time", () => {
  expect([-5, 999, 59_999, 60_000, 3_599_000, 7_200_000, 90_000_000].map(elapsed)).toEqual(["0s", "0s", "59s", "1m", "59m", "2h", "1d"]);
});
