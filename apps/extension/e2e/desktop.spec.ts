import type { NativeOut } from "@agentwidget/protocol";
import { expect, ID, setWorking, test, URLS } from "./harness.ts";

const capabilities = { approve: true, deny: true, denyWithNote: true, answerQuestions: true, open: true };
const local = (id: string, state: string, title: string, step: string | null = null) => ({
  id, agent: "claude-code", title, cwd: "/home/me/code", state, step, startedAt: Date.now() - 65_000, turnStartedAt: null,
  lastActivityAt: Date.now(), capabilities,
});
const lists = (got: NativeOut[]) => got.flatMap((m) => (m.kind === "web_sessions" ? [m.sessions] : []));

test("with the desktop app: hello, the full list, changes, and local agents to look at", async ({ app, host }) => {
  host.install();
  await app.turnOn("chatgpt");
  const chat = await app.open("chatgpt");
  await app.showPopup();
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect(app.popup.locator("#desktop-status")).toHaveText("Connected to the desktop app.");
  expect(host.starts()[0]!.origin).toBe(`chrome-extension://${ID}/`);
  expect(host.got()[0]).toEqual({ kind: "web_hello", v: 1 });
  await expect.poll(() => lists(host.got()).at(-1)).toMatchObject([{ agent: "chatgpt-web", title: "Trip ideas", state: "idle" }]);
  await setWorking(chat, true);
  await expect.poll(() => lists(host.got()).at(-1)?.[0]?.state).toBe("working");
  await setWorking(chat, false);
  await expect.poll(() => lists(host.got()).at(-1)?.[0]?.state).toBe("done");
  // Only the agreed fields leave the browser.
  expect(Object.keys(lists(host.got()).at(-1)![0]!).sort()).toEqual(["agent", "since", "state", "tabId", "title"]);

  const agents = app.popup.getByRole("region", { name: "On this computer" });
  await expect(agents.getByText("No agents are running.")).toBeVisible();
  host.say({ kind: "web_snapshot", revision: 2, sessions: [
    local("a", "needs_you", "<b>wayfare</b>", "npm install zod"), local("b", "working", "blog"),
    { ...local("chatgpt-web:1", "working", "Trip ideas"), agent: "chatgpt-web" },
  ] });
  await expect(agents.getByRole("listitem")).toHaveCount(2);
  await expect(agents.getByRole("listitem").first()).toContainText("<b>wayfare</b>");
  await expect(agents.getByRole("listitem").first()).toContainText("Needs you");
  await expect(agents.getByRole("listitem").first()).toContainText("1m");
  await expect(agents.getByText("Answer in the AgentWidget desktop app")).toBeVisible();
  if (process.env.SHOTS) await app.popup.setViewportSize({ width: 360, height: 900 }).then(() => app.popup.screenshot({ path: `${process.env.SHOTS}/popup-desktop.png` }));

  // View only: nothing to press on a local agent, and nothing anywhere that could answer.
  await expect(agents.locator("button, a, input, [role=button], [tabindex]")).toHaveCount(0);
  await agents.getByRole("listitem").first().click();
  const controls = await app.popup.locator("button, a, input, [role=button]").evaluateAll((all) =>
    all.map((e) => `${e.textContent} ${e.getAttribute("aria-label") ?? ""} ${e.id}`));
  expect(controls.filter((c) => /allow|approve|deny|accept|reject|answer/i.test(c))).toEqual([]);
  expect(new Set(host.got().map((m) => m.kind))).toEqual(new Set(["web_hello", "web_sessions"]));
});

test("the desktop app can bring a chat forward, but only one we track", async ({ app, host }) => {
  host.install();
  await app.turnOn("chatgpt");
  await app.open("chatgpt");
  const other = await app.context.newPage();
  await other.goto("https://example.com/");
  await app.showPopup();
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect.poll(() => lists(host.got()).at(-1)?.length).toBe(1);
  const tracked = lists(host.got()).at(-1)![0]!.tabId;
  const untracked = await app.popup.evaluate(async (t) => (await chrome.tabs.query({})).filter((x) => x.id !== t).map((x) => x.id!), tracked);
  const popupUrl = app.popup.url();
  const dbg = () => app.popup.evaluate(async () => JSON.stringify({ t: (await chrome.tabs.query({})).map((x) => [x.id, x.windowId, x.active, x.url ?? null]), w: (await chrome.windows.getAll()).map((w) => [w.id, w.focused]), l: await chrome.windows.getLastFocused().then((w) => w.id, String) }));
  const before = await dbg();
  // Odd messages and tabs that are not ours, then something we can see arrive.
  host.say(...untracked.map((tabId) => ({ kind: "focus_tab", tabId })), { kind: "focus_tab", tabId: "1" }, { kind: "answer" }, [],
    { kind: "web_snapshot", revision: 3, sessions: [local("a", "idle", "marker")] });
  await expect(app.popup.getByText("marker")).toBeVisible();
  if (before.includes('true,null') || (await app.activeUrl()) !== popupUrl) console.log("DBG", tracked, before, await dbg());
  expect(await app.activeUrl()).toBe(popupUrl);
  host.say({ kind: "focus_tab", tabId: tracked });
  await expect.poll(() => app.activeUrl()).toBe(URLS.chatgpt);
});

test("without the desktop app: says so, retries slowly, and web chats still work", async ({ app, host }) => {
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await app.showPopup();
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect(app.popup.locator("#desktop-status")).toContainText("Desktop app not found.");
  await expect(app.popup.getByRole("region", { name: "On this computer" })).toBeHidden();
  await setWorking(chat, true);
  await app.expectChat("Launch plan", "Working");
  await setWorking(chat, false);
  await app.expectChat("Launch plan", "Done");
  // Installed later: it connects on its own.
  host.install();
  await expect(app.popup.locator("#desktop-status")).toHaveText("Connected to the desktop app.", { timeout: 30_000 });
  await expect.poll(() => lists(host.got()).at(-1)?.[0]?.title).toBe("Launch plan");
});

test("a helper that keeps crashing is retried 1, 2, 4 seconds apart, then recovers", async ({ app, host }) => {
  host.install();
  host.mode("crash");
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect.poll(() => host.starts().length, { timeout: 20_000 }).toBe(4);
  await expect(app.popup.locator("#desktop-status")).toContainText("Desktop app isn't running.");
  const at = host.starts().map((s) => s.at);
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  for (const [i, least] of [1000, 2000, 4000].entries()) expect(gaps[i]).toBeGreaterThanOrEqual(least - 100);
  host.mode("ok");
  await expect(app.popup.locator("#desktop-status")).toHaveText("Connected to the desktop app.", { timeout: 20_000 });
});

test("a helper that dies later is replaced and gets the full list again", async ({ app, host }) => {
  host.install();
  await app.turnOn("claude");
  await app.open("claude");
  await app.showPopup();
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  host.say({ kind: "web_snapshot", revision: 2, sessions: [local("a", "working", "wayfare")] });
  await expect(app.popup.getByText("wayfare")).toBeVisible();
  await expect.poll(() => lists(host.got()).length).toBeGreaterThan(0);
  host.say();
  host.kill();
  // Old local agents must not linger once the link is gone.
  await expect(app.popup.getByText("wayfare")).toHaveCount(0);
  await expect.poll(() => host.starts().length).toBe(2);
  await expect(app.popup.locator("#desktop-status")).toHaveText("Connected to the desktop app.");
  const log = host.log();
  const after = log.slice(log.indexOf(log.filter((l) => l.start !== undefined).at(-1)!) + 1).map((l) => l.got);
  expect(after[0]).toEqual({ kind: "web_hello", v: 1 });
  expect(after[1]).toMatchObject({ kind: "web_sessions", sessions: [{ title: "Launch plan" }] });
});

test("reconnects after a service worker restart, and stops when turned off", async ({ app, host }) => {
  host.install();
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await app.showPopup();
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect.poll(() => lists(host.got()).at(-1)?.length).toBe(1);
  await app.stopWorker();
  await setWorking(chat, true);
  await expect.poll(() => host.starts().length).toBe(2);
  await expect.poll(() => lists(host.got()).at(-1)?.[0]?.state).toBe("working");
  await app.popup.getByRole("switch", { name: "desktop app" }).uncheck();
  await expect(app.popup.locator("#desktop-status")).toHaveText("Off. Web chats still work without it.");
  await app.popup.waitForTimeout(3000);
  expect(host.starts()).toHaveLength(2);
});

test("a slow permission check never puts an old status back", async ({ app }) => {
  await app.popup.addInitScript(() => {
    const real = chrome.permissions.contains.bind(chrome.permissions) as (p: chrome.permissions.Permissions) => Promise<boolean>;
    chrome.permissions.contains = (async (p: chrome.permissions.Permissions) => {
      await new Promise((r) => setTimeout(r, 300));
      return real(p);
    }) as typeof chrome.permissions.contains;
  });
  await app.popup.reload();
  await app.popup.waitForTimeout(1500);
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await app.popup.waitForTimeout(3000); // every pending read has ended
  await expect(app.popup.locator("#desktop-status")).toContainText("Desktop app not found.", { timeout: 1 });
});

test("a silent helper counts as not running, until it speaks", async ({ app, host }) => {
  host.install();
  host.mode("silent");
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect(app.popup.locator("#desktop-status")).toContainText("Desktop app isn't running.");
  await expect(app.popup.getByRole("region", { name: "On this computer" })).toBeHidden();
  host.say({ kind: "web_snapshot", revision: 1, sessions: [local("a", "working", "wayfare")] });
  await expect(app.popup.getByText("wayfare")).toBeVisible();
  await expect(app.popup.locator("#desktop-status")).toHaveText("Connected to the desktop app.");
  expect(host.starts()).toHaveLength(1);
});

test("the desktop app is opened, closed and opened again on one connection", async ({ app, host }) => {
  host.install();
  host.mode("closed");
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await app.showPopup();
  const status = app.popup.locator("#desktop-status");
  const agents = app.popup.getByRole("region", { name: "On this computer" });
  await app.popup.getByRole("switch", { name: "desktop app" }).check();
  await expect(status).toContainText("Desktop app isn't running.", { timeout: 4000 }); // sooner than the silence limit
  await expect(agents).toBeHidden();

  host.say({ kind: "web_snapshot", revision: 1, sessions: [local("a", "needs_you", "wayfare")] });
  await expect(status).toHaveText("Connected to the desktop app.");
  await expect(agents.getByText("wayfare")).toBeVisible();

  // Straight after each other: the agents must not come back.
  host.say({ kind: "web_snapshot", revision: 2, sessions: [local("a", "working", "wayfare")] }, { kind: "desktop_closed" });
  await expect(status).toContainText("Desktop app isn't running.");
  await expect(agents).toBeHidden();
  await expect(app.popup.getByText("wayfare")).toHaveCount(0);

  // The port is still open, so the helper keeps getting the web chats meanwhile.
  await setWorking(chat, true);
  await expect.poll(() => lists(host.got()).at(-1)?.[0]?.state).toBe("working");
  await app.expectChat("Launch plan", "Working");

  host.say({ kind: "web_snapshot", revision: 1, sessions: [local("b", "idle", "blog")] });
  await expect(status).toHaveText("Connected to the desktop app.");
  await expect(agents.getByRole("listitem")).toHaveCount(1);
  await expect(agents.getByText("blog")).toBeVisible();
  expect(host.starts()).toHaveLength(1);
});
