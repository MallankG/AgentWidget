import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { AGENT_LABELS, type AgentKind } from "@agentwidget/protocol";
import { addRequest, addSession, bubble, command, expect, openOverlay, openPanel, pet, test } from "./helpers.ts";

const inWindow = async (page: Page, selector: string) => {
  for (const el of await page.locator(selector).all()) {
    const b = (await el.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(420);
    expect(b.y + b.height).toBeLessThanOrEqual(640);
  }
};

test("a 5,000 line command is all there, scrolls, and keeps its buttons in view", async ({ page }) => {
  await openOverlay(page);
  const lines = Array.from({ length: 5000 }, (_, i) => `echo line ${i}`);
  await addRequest(page, { body: command(lines.join("\n")), risks: ["deletes", "elevated"] });
  await inWindow(page, ".bubble, .actions, .actions button, .pet-button");
  expect(await page.locator(".bubble pre").textContent()).toBe(lines.join("\n"));
  const more = page.getByRole("button", { name: "Scroll for more" });
  await more.click();
  await expect(more).toBeVisible();
  const region = page.getByRole("region", { name: "Full request" });
  await region.focus(); // reachable by keyboard
  await page.keyboard.press("End");
  await expect(more).toHaveCount(0);
});

test("fits with every agent running, the largest pets, and a long one-line command", async ({ page }) => {
  await openOverlay(page);
  await page.evaluate(() => window.__mock!.setSettings({ scale: 1.5 }));
  for (const agent of Object.keys(AGENT_LABELS) as AgentKind[]) await addSession(page, { id: `${agent}:1`, agent });
  await expect(page.locator(".pet-button")).toHaveCount(8);
  await addRequest(page, { body: command("x".repeat(20_000)), risks: ["deletes", "force_push", "pipes_to_shell", "elevated", "hidden_text"] });
  await expect(bubble(page)).toBeVisible();
  await inWindow(page, ".bubble, .actions button, .pet-button");
  const rows = new Set(await page.locator(".pet-button").evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().bottom))));
  expect(rows.size).toBe(2);
  const inBubble = async () => {
    const outer = (await bubble(page).boundingBox())!;
    for (const part of await page.locator(".scroll, .actions, .actions button, .actions textarea").all()) {
      const b = (await part.boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(outer.y);
      expect(b.y + b.height).toBeLessThanOrEqual(outer.y + outer.height);
    }
  };
  await inBubble();
  expect((await page.locator(".scroll").boundingBox())!.height).toBeGreaterThanOrEqual(38);
  const wide = await page.locator(".scroll-box").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wide).toBeLessThanOrEqual(0);
  // Its two tallest moments: the hold hint, and writing a note.
  await page.getByRole("button", { name: "Hold to allow once" }).click();
  await expect(page.locator(".hold-hint")).toBeVisible();
  await inBubble();
  await page.getByRole("button", { name: "Deny with note" }).click();
  await expect(page.locator(".note")).toBeVisible();
  await inBubble();
});

test("agent text stays plain text", async ({ page }) => {
  await openOverlay(page);
  const evil = `<img src=x onerror="alert(1)"><script>alert(2)</script>\u202Egnp.exe\u202C\u200B`;
  const shown = `<img src=x onerror="alert(1)"><script>alert(2)</script>⟦U+202E⟧gnp.exe⟦U+202C⟧⟦U+200B⟧`;
  await addSession(page, { id: "claude-code:1", title: evil, step: evil });
  await addRequest(page, { body: { type: "command", command: evil, reason: evil } });
  await expect(page.locator(".bubble pre")).toHaveText(shown);
  await expect(page.locator(".bubble .reason")).toHaveText(shown);
  await expect(page.locator(".bubble .card-meta")).toContainText(shown);
  await expect(page.locator(".bubble img, .bubble script")).toHaveCount(0);
});

test("reduced motion: nothing moves and every state still has its pose", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openOverlay(page, "demo");
  await expect(bubble(page)).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(page.locator(".aw-pet.is-needs_you")).toHaveCount(2);
});

test("pets that are not busy come to rest", async ({ page }) => {
  await openOverlay(page);
  await addSession(page, { id: "a", state: "idle" });
  await addSession(page, { id: "b", agent: "codex", state: "error" });
  await addSession(page, { id: "c", agent: "cursor", state: "unknown" });
  await expect(pet(page, "cursor")).toBeVisible();
  const endless = await page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity).length);
  expect(endless).toBe(0);
});

test.describe("accessibility", () => {
  const check = async (page: Page) => {
    // axe ships types for its own Playwright version; the page is the same thing.
    const target = page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"];
    const { violations } = await new AxeBuilder({ page: target }).analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);
  };
  for (const colorScheme of ["light", "dark"] as const) {
    test(`overlay, ${colorScheme}`, async ({ page }) => {
      // Opacity while arriving would count as low contrast.
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await openOverlay(page, "demo");
      await expect(bubble(page).getByRole("button", { name: "Allow once" })).toBeEnabled();
      await check(page);
      await page.getByRole("button", { name: "Next request" }).click();
      await expect(bubble(page).getByRole("button", { name: "Hold to allow once" })).toBeEnabled();
      await check(page);
      await pet(page, "claude-code").click();
      await check(page);
    });
    test(`panel, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await openPanel(page, "sessions", "demo");
      await expect(page.getByRole("button", { name: "Allow once", exact: true })).toBeEnabled();
      await check(page);
      await page.getByRole("link", { name: "Settings" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
      await check(page);
      await openPanel(page, "setup", "fresh");
      await page.getByRole("button", { name: "Connect Claude Code" }).click();
      await expect(page.getByRole("button", { name: "Make this change" })).toBeVisible();
      await check(page);
    });
  }
});
