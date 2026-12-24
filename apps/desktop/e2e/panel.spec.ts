import { addRequest, addSession, answers, callsTo, command, expect, openPanel, removeRequest, test } from "./helpers.ts";

test("setup: preview, connect, test, disconnect", async ({ page }) => {
  await openPanel(page, "setup", "fresh");
  const card = page.getByRole("article", { name: "Claude Code" });
  await expect(card).toContainText("Not connected");
  await expect(page.getByText("Not found: Gemini CLI")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send test request" })).toBeDisabled();

  await card.getByRole("button", { name: "Connect Claude Code" }).click();
  await expect(card).toContainText("~/.claude/settings.json");
  await expect(card.locator(".run-add").first()).toContainText("PermissionRequest");
  await expect(card.locator(".run-same").first()).toContainText("say done"); // their own hook, untouched
  expect(await callsTo(page, "connectAgent")).toEqual([]); // nothing changed yet

  await card.getByRole("button", { name: "Make this change" }).click();
  await expect(card.locator(".status")).toHaveText("Connected");
  expect(await callsTo(page, "updateSettings")).toEqual([[{ setupDone: true }]]);

  await page.getByRole("button", { name: "Send test request" }).click();
  await expect(page.getByText("Your pet is waving.")).toBeVisible();
  await page.getByRole("link", { name: "Answer it here" }).click();
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  await expect(page.getByText("Allowed once")).toBeVisible();
  await page.getByRole("link", { name: "Setup" }).click();
  await expect(page.getByText("It works.")).toBeVisible();

  await card.getByRole("button", { name: "Disconnect Claude Code" }).click();
  await expect(card.getByRole("heading", { name: "This will be removed" })).toBeFocused();
  await expect(card.locator(".run-del").first()).toContainText("PermissionRequest");
  await card.getByRole("button", { name: "Remove it" }).click();
  await expect(card).toContainText("Not connected");
});

test("setup: says what is still left to do", async ({ page }) => {
  await openPanel(page, "setup", "fresh");
  const card = page.getByRole("article", { name: "Codex" });
  await card.getByRole("button", { name: "Connect Codex" }).click();
  await card.getByRole("button", { name: "Make this change" }).click();
  await expect(card).toContainText("One more step: Open Codex, type /hooks and trust the AgentWidget hook.");
});

test("setup: a file that changed is shown again, never overwritten", async ({ page }) => {
  await openPanel(page, "setup", "fresh");
  const card = page.getByRole("article", { name: "Codex" });
  await card.getByRole("button", { name: "Connect Codex" }).click();
  await expect(card.getByRole("button", { name: "Make this change" })).toBeVisible();
  await page.evaluate(() => { window.__mock!.configs.codex = '{\n  "someone": "else"\n}\n'; });
  await card.getByRole("button", { name: "Make this change" }).click();
  await expect(card.getByRole("alert")).toContainText("The settings file changed after you opened this.");
  await expect(card.locator(".diff")).toContainText('"someone": "else"');
  await expect(card).toContainText("Not connected");
  await card.getByRole("button", { name: "Make this change" }).click();
  await expect(card.locator(".status")).toHaveText("Connected");
  await expect(card.getByRole("alert")).toHaveCount(0);
});

test("setup: a broken file is explained", async ({ page }) => {
  await openPanel(page, "setup", "fresh");
  await page.evaluate(() => {
    const mock = window.__mock!;
    mock.fail("previewConnect", { code: "config_invalid", message: "x" });
    mock.agents = mock.agents.map((a) => (a.agent === "codex" ? { ...a, nextStep: "hooks.json is not plain JSON (line 3, column 1)" } : a));
  });
  await page.getByRole("button", { name: "Look again" }).click();
  await expect(page.getByRole("article", { name: "Codex" })).toContainText("line 3, column 1");
  await page.getByRole("button", { name: "Connect Codex" }).click();
  await expect(page.getByRole("article", { name: "Codex" }).getByRole("alert")).toContainText("We can't read this settings file");
});

test("setup: says so when the test never arrives", async ({ page }) => {
  await page.clock.install();
  await openPanel(page, "setup");
  await page.evaluate(() => { window.__mock!.testArrives = false; });
  await page.getByRole("button", { name: "Send test request" }).click();
  await expect(page.getByText("Sending…")).toBeVisible();
  await page.clock.runFor(10_500);
  await expect(page.getByText("Nothing arrived.")).toBeVisible();
});

test("settings: every switch saves, and a failure does not pretend", async ({ page }) => {
  await openPanel(page, "settings");
  for (const [name, patch] of [
    ["Do Not Disturb", { doNotDisturb: true }], ["Play a soft sound", { sound: true }], ["Show pets", { petsVisible: false }],
    ["Hide from screen sharing", { hideFromCapture: false }], ["Open when I log in", { launchAtLogin: true }],
    ["Count what I use", { localStats: true }], ["Codex", { mutedAgents: ["codex"] }],
  ] as const) {
    const toggle = page.getByRole("switch", { name, exact: true });
    const was = await toggle.isChecked();
    await toggle.click();
    await expect(toggle).toBeChecked({ checked: !was });
    expect((await callsTo(page, "updateSettings")).at(-1)).toEqual([patch]);
  }
  await page.getByRole("slider", { name: "Pet size" }).press("ArrowRight");
  expect((await callsTo(page, "updateSettings")).at(-1)).toEqual([{ scale: 1.25 }]);
  await expect(page.getByText("May not work on newer versions of macOS.")).toBeVisible();

  await page.evaluate(() => window.__mock!.setSettings({ position: { x: 1, y: 2 } }));
  await page.getByRole("button", { name: "Back to corner" }).click();
  expect((await callsTo(page, "updateSettings")).at(-1)).toEqual([{ position: null }]);

  await page.evaluate(() => window.__mock!.fail("updateSettings", { code: "io", message: "x" }));
  await page.getByRole("switch", { name: "Do Not Disturb" }).click();
  await expect(page.getByRole("alert")).toContainText("Couldn't save that.");
  await expect(page.getByRole("switch", { name: "Do Not Disturb" })).toBeChecked();
});

test("sessions: answers requests and lists agents", async ({ page }) => {
  await openPanel(page, "sessions");
  await expect(page.getByRole("heading", { name: "Nothing running" })).toBeVisible();
  await expect(page.getByText("Nothing leaves this device.")).toBeVisible();
  await addSession(page, { id: "chatgpt-web:4", agent: "chatgpt-web", title: "Trip ideas", cwd: null });
  await addRequest(page, { body: command("first") });
  await addRequest(page, { body: command("second") });
  await expect(page.locator(".card")).toHaveCount(2);
  await page.locator(".card").nth(1).getByRole("button", { name: "Deny", exact: true }).click();
  await expect(page.locator(".card").nth(1)).toContainText("Denied");
  await expect(page.locator(".card")).toHaveCount(1);
  await removeRequest(page, "r1");
  await expect(page.locator(".card")).toContainText("Already answered");
  await expect(page.locator(".card")).toHaveCount(0);
  expect(await answers(page)).toEqual([["r2", { type: "deny", note: null }]]);
  await page.getByRole("button", { name: "Open Trip ideas" }).click();
  expect(await callsTo(page, "openSession")).toEqual([["chatgpt-web:4"]]);
});
