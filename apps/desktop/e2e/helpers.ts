import { expect, test as base, type Page } from "@playwright/test";
import type { Request, Session, Settings } from "@agentwidget/protocol";
import type { MockCall } from "../src/bridge/mock.ts";

/** Fails any test in which the page logs an error, including blocked scripts and styles. */
export const test = base.extend<{ noErrors: void }>({
  noErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); void d.dismiss(); });
    await use();
    expect(errors).toEqual([]);
  }, { auto: true }],
});
export { expect };

export async function openOverlay(page: Page, scenario = "blank"): Promise<void> {
  await page.goto(`/index.html?scenario=${scenario}`);
  await expect(page.getByRole("group", { name: "Your agents" })).toBeVisible();
}
export async function openPanel(page: Page, at: string, scenario = "blank"): Promise<void> {
  await page.setViewportSize({ width: 860, height: 700 });
  await page.goto(`/panel.html?scenario=${scenario}#${at}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

export const addRequest = (page: Page, over: Partial<Request> = {}) =>
  page.evaluate((o) => window.__mock!.addRequest(o).id, over);
export const removeRequest = (page: Page, id: string) => page.evaluate((i) => window.__mock!.removeRequest(i), id);
export const addSession = (page: Page, over: Partial<Session> = {}) =>
  page.evaluate((o) => { window.__mock!.addSession(o); }, over);
export const setSettings = (page: Page, patch: Partial<Settings>) =>
  page.evaluate((p) => window.__mock!.setSettings(p), patch);
export const callsTo = (page: Page, command: MockCall["command"]) =>
  page.evaluate((c) => window.__mock!.callsTo(c), command);
export const answers = (page: Page) => callsTo(page, "answerRequest");

export const bubble = (page: Page) => page.locator(".bubble");
export const pet = (page: Page, agent: string) => page.locator(`.pet-button[data-agent="${agent}"]`);
export const command = (text: string): Request["body"] => ({ type: "command", command: text, reason: null });
