// Browser, extension, helper and core, all real. Only the web pages and the desktop window are not.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, expect, setWorking, test as base, URLS } from "./harness.ts";
import { Desktop, registerHelper } from "./real.ts";

const test = base.extend<{ temp: string; desktop: Desktop }>({
  // Short, because a socket path has a length limit.
  temp: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), "aw-r-"));
    await use(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  },
  browserEnv: async ({ temp }, use) => { await use({ AGENTWIDGET_HOME: join(temp, "aw") }); },
  desktop: async ({ temp, profile }, use) => {
    registerHelper(profile);
    const home = join(temp, "home");
    mkdirSync(home);
    const desktop = new Desktop(home, join(temp, "aw"));
    await use(desktop);
    await desktop.kill();
  },
});

const status = (app: App) => app.popup.locator("#desktop-status");
const agents = (app: App) => app.popup.getByRole("region", { name: "On this computer" });
const connect = (app: App) => app.popup.getByRole("switch", { name: "desktop app" }).check();
const tabId = (app: App, url: string) =>
  app.popup.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);

test("web chats reach the core, and it can bring the right tab forward", async ({ desktop, app }) => {
  await desktop.start();
  expect(desktop.snapshot?.extensionConnected ?? false).toBe(false);
  await app.turnOn("chatgpt", "claude");
  const chatgpt = await app.open("chatgpt");
  await app.open("claude");
  await app.showPopup();
  await connect(app);
  await expect(status(app)).toHaveText("Connected to the desktop app.");
  const ids = { chatgpt: `chatgpt-web:${await tabId(app, URLS.chatgpt)}`, claude: `claude-web:${await tabId(app, URLS.claude)}` };
  const expectChats = (state: string) => expect.poll(() => desktop.chats()).toEqual([
    { id: ids.claude, title: "Launch plan", state: "idle" }, { id: ids.chatgpt, title: "Trip ideas", state },
  ]);
  await expectChats("idle");
  expect(desktop.snapshot!.extensionConnected).toBe(true);
  await setWorking(chatgpt, true);
  await expectChats("working");
  await setWorking(chatgpt, false);
  await expectChats("done");

  await desktop.open(ids.claude);
  await expect.poll(() => app.activeUrl()).toBe(URLS.claude);
  await desktop.open(ids.chatgpt);
  await expect.poll(() => app.activeUrl()).toBe(URLS.chatgpt);
  await expectChats("idle"); // it has been looked at

  await app.turnOff("claude");
  await expect.poll(() => desktop.chats().map((c) => c.id)).toEqual([ids.chatgpt]);
});

test("a local agent shows in the popup, without what it asks", async ({ desktop, app }) => {
  await desktop.start();
  await connect(app);
  await expect(agents(app).getByText("No agents are running.")).toBeVisible();
  const common = { session_id: "s1", cwd: "/tmp/wayfare", transcript_path: "/tmp/none" };
  const prompt = await desktop.hook({ ...common, hook_event_name: "UserPromptSubmit", prompt: "hello" }).done;
  expect(prompt).toEqual({ code: 0, stdout: "" });
  const agent = agents(app).getByRole("listitem");
  await expect(agent).toHaveCount(1);
  await expect(agent).toContainText("Claude Code");
  await expect(agent).toContainText("wayfare");
  await expect(agent).toContainText("Working");

  const asking = desktop.hook({
    ...common, hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "cat top-secret" },
  });
  try {
    await expect(agent).toContainText("Needs you");
    await expect(agents(app).locator("button, a, input, [role=button]")).toHaveCount(0);
    const known = await app.popup.evaluate(async () => document.body.innerHTML + JSON.stringify(await chrome.storage.session.get()));
    expect(known).not.toContain("top-secret");
    // The app dies while the agent waits: no answer, so the agent asks in its own way.
    await desktop.kill();
    expect(await asking.done).toEqual({ code: 0, stdout: "" });
  } finally {
    asking.stop();
  }
  await expect(status(app)).toContainText("Desktop app isn't running.");
  await expect(agents(app)).toBeHidden();
});

test("the desktop app crashes and comes back, and gets the tabs again", async ({ desktop, app }) => {
  await app.turnOn("chatgpt");
  const chat = await app.open("chatgpt");
  await app.showPopup();
  await connect(app);
  await expect(status(app)).toContainText("Desktop app isn't running.");

  await desktop.start(); // opened after the browser
  await expect(status(app)).toHaveText("Connected to the desktop app.");
  await expect.poll(() => desktop.chats().map((c) => c.state)).toEqual(["idle"]);

  await desktop.kill();
  await expect(status(app)).toContainText("Desktop app isn't running.");
  await setWorking(chat, true); // changes while the app is away
  await app.expectChat("Trip ideas", "Working");

  await desktop.start();
  await expect(status(app)).toHaveText("Connected to the desktop app.");
  await expect.poll(() => desktop.chats()).toEqual([
    { id: `chatgpt-web:${await tabId(app, URLS.chatgpt)}`, title: "Trip ideas", state: "working" },
  ]);
  expect(desktop.snapshot!.extensionConnected).toBe(true);
});
