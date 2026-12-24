// The build people install, not the test build.
import { join } from "node:path";
import { expect, test } from "./harness.ts";

test.use({ extension: join(import.meta.dirname, "../dist") });

test("starts with no access to any site, and watches nothing", async ({ app }) => {
  const granted = await app.popup.evaluate(() => chrome.permissions.getAll());
  expect(granted.origins).toEqual([]);
  expect([...granted.permissions!].sort()).toEqual(["alarms", "scripting", "storage"]);
  await app.open("chatgpt");
  await app.showPopup();
  await expect(app.popup.getByText("Turn on a site below")).toBeVisible();
  expect(await app.registered()).toEqual([]);
  for (const box of await app.popup.getByRole("switch").all()) await expect(box).not.toBeChecked();
});

test("a saved switch without the browser's permission does nothing", async ({ app }) => {
  await app.popup.evaluate(() => chrome.storage.local.set({
    settings: { sites: { "chatgpt-web": true, "claude-web": true, "gemini-web": true }, desktop: true, notifyDone: true },
  }));
  await app.open("chatgpt");
  await app.showPopup();
  await app.popup.waitForTimeout(1500);
  expect(await app.registered()).toEqual([]);
  await expect(app.chats()).toHaveCount(0);
  await expect(app.popup.getByRole("switch", { name: "ChatGPT" })).not.toBeChecked();
  await expect(app.popup.locator("#desktop-status")).toHaveText("Off. Web chats still work without it.");
});
