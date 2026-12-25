import { audit, expect, page as html, setWorking, test, URLS, type SiteName } from "./harness.ts";

const TITLES: Record<SiteName, string> = { chatgpt: "Trip ideas", claude: "Launch plan", gemini: "Compare phones" };

for (const site of Object.keys(URLS) as SiteName[]) {
  test(`${site}: idle, working, done, then idle once viewed`, async ({ app }) => {
    await app.turnOn(site);
    const chat = await app.open(site);
    await app.showPopup();
    await app.expectChat(TITLES[site], "Idle");
    await setWorking(chat, true);
    await app.expectChat(TITLES[site], "Working");
    expect(await app.badge()).toBe("");
    await setWorking(chat, false);
    await app.expectChat(TITLES[site], "Done");
    await expect.poll(() => app.badge()).toBe("1");
    await expect(app.popup.locator("#announce")).toHaveText(`${TITLES[site]}: done`);
    await chat.bringToFront();
    await app.expectChat(TITLES[site], "Idle");
    await expect.poll(() => app.badge()).toBe("");
  });
}

test("a short gap does not count as done", async ({ app }) => {
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await app.showPopup();
  await setWorking(chat, true);
  await app.expectChat("Launch plan", "Working");
  const states = app.popup.evaluate(() => new Promise<string[]>((resolve) => {
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(document.querySelector("#web .state")?.textContent ?? "none"));
    watch.observe(document.querySelector("#web")!, { subtree: true, childList: true });
    setTimeout(() => resolve([...new Set(seen)]), 5000);
  }));
  for (let i = 0; i < 4; i++) {
    await setWorking(chat, false);
    await chat.waitForTimeout(700);
    await setWorking(chat, true);
    await chat.waitForTimeout(300);
  }
  expect((await states).filter((s) => s !== "Working")).toEqual([]);
  await app.expectChat("Launch plan", "Working");
});

test("a reply that ends while you watch goes straight to idle", async ({ app }) => {
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await setWorking(chat, true);
  await app.expectChat("Launch plan", "Working");
  await setWorking(chat, false);
  await app.expectChat("Launch plan", "Idle");
  expect(await app.badge()).toBe("");
});

test("clicking a chat goes to its tab, by mouse and by keyboard", async ({ app }) => {
  await app.turnOn("chatgpt", "claude");
  await app.open("chatgpt");
  await app.open("claude");
  await app.showPopup();
  // A real popup closes after the click. Here it is a tab we still need.
  await app.popup.evaluate(() => { window.close = () => undefined; });
  await app.chat("Trip ideas").getByRole("button").click();
  await expect.poll(() => app.activeUrl()).toBe(URLS.chatgpt);
  await app.showPopup();
  await app.chat("Launch plan").getByRole("button").focus();
  await app.popup.keyboard.press("Enter");
  await expect.poll(() => app.activeUrl()).toBe(URLS.claude);
});

test("several tabs are kept apart, and closing or leaving removes one", async ({ app }) => {
  await app.turnOn("chatgpt", "claude", "gemini");
  app.pages.set("https://chatgpt.com/c/2", html("chatgpt/working", "Second chat"));
  await app.open("chatgpt");
  const second = await app.open("chatgpt", "https://chatgpt.com/c/2");
  const claude = await app.open("claude");
  await app.open("gemini");
  await app.showPopup();
  await expect(app.chats()).toHaveCount(4);
  await app.expectChat("Second chat", "Working");
  await app.expectChat("Trip ideas", "Idle");
  await expect(app.chats().first()).toContainText("Second chat"); // working before idle
  await second.close();
  await expect(app.chats()).toHaveCount(3);
  await claude.goto("https://example.com/");
  await expect(app.chats()).toHaveCount(2);
  await claude.goto(URLS.gemini);
  await expect(app.chats()).toHaveCount(3);
});

test("reloading starts over and never says done", async ({ app }) => {
  await app.turnOn("chatgpt");
  app.pages.set(URLS.chatgpt, html("chatgpt/working"));
  const chat = await app.open("chatgpt");
  await app.showPopup();
  await app.expectChat("Trip ideas", "Working");
  app.pages.set(URLS.chatgpt, html("chatgpt/idle"));
  await chat.reload();
  await app.expectChat("Trip ideas", "Idle");
  await app.popup.waitForTimeout(3000);
  await app.expectChat("Trip ideas", "Idle");
});

test("moving to another chat in the same page is not done", async ({ app }) => {
  await app.turnOn("claude");
  const chat = await app.open("claude");
  await app.showPopup();
  await setWorking(chat, true);
  await app.expectChat("Launch plan", "Working");
  await chat.evaluate(() => { history.pushState({}, "", "/chat/2"); document.title = "Other chat - Claude"; });
  await setWorking(chat, false);
  await app.expectChat("Other chat", "Idle");
  await app.popup.waitForTimeout(3000);
  await app.expectChat("Other chat", "Idle");
});

test("pages it does not understand are unknown", async ({ app }) => {
  await app.turnOn("chatgpt", "claude", "gemini");
  for (const site of Object.keys(URLS) as SiteName[]) {
    app.pages.set(URLS[site], html(`${site}/redesign`, `New ${site}`));
    await app.open(site);
  }
  app.pages.set("https://claude.ai/login", html("claude/login", "Sign in"));
  await app.open("claude", "https://claude.ai/login");
  await app.showPopup();
  for (const t of ["New chatgpt", "New claude", "New gemini", "Sign in"]) await app.expectChat(t, "Unknown");
});

test("state survives a service worker restart", async ({ app }) => {
  await app.turnOn("chatgpt", "claude");
  const a = await app.open("chatgpt");
  const b = await app.open("claude");
  await app.showPopup();
  await setWorking(a, true);
  await app.expectChat("Trip ideas", "Working");
  await setWorking(a, false);
  await app.expectChat("Trip ideas", "Done");
  await setWorking(b, true);
  await app.expectChat("Launch plan", "Working");

  const worker = await app.worker();
  await worker.evaluate(() => { (globalThis as { marker?: number }).marker = 1; });
  await app.stopWorker();
  await setWorking(b, false); // wakes it
  await app.expectChat("Launch plan", "Done");
  await app.expectChat("Trip ideas", "Done");
  await expect.poll(() => app.badge()).toBe("2");
  // It really was a new worker, not the old one still running.
  await expect.poll(async () => {
    for (const w of app.context.serviceWorkers()) {
      const marker = await w.evaluate(() => (globalThis as { marker?: number }).marker ?? 0).catch(() => 1);
      if (marker === 0) return true;
    }
    return false;
  }).toBe(true);
});

test("a tab closed while the service worker is stopped is not listed", async ({ app }) => {
  await app.turnOn("chatgpt", "claude");
  const a = await app.open("chatgpt");
  await app.open("claude");
  await app.showPopup();
  await expect(app.chats()).toHaveCount(2);
  await app.stopWorker();
  await a.close();
  await expect(app.chats()).toHaveCount(1);
});

test("turning a site on covers open tabs, and off removes everything", async ({ app }) => {
  expect(await app.registered()).toEqual([]);
  const chat = await app.open("claude");
  await app.showPopup();
  await expect(app.popup.getByText("Turn on a site below")).toBeVisible();
  await expect(app.chats()).toHaveCount(0);
  await app.turnOn("claude"); // the tab is already open and is not reloaded
  await app.expectChat("Launch plan", "Idle");
  await app.popup.getByRole("switch", { name: "Claude" }).uncheck();
  await expect(app.chats()).toHaveCount(0);
  await expect.poll(() => app.registered()).toEqual([]);
  await setWorking(chat, true);
  await app.popup.waitForTimeout(1500);
  await expect(app.chats()).toHaveCount(0);
  await app.turnOn("claude");
  await app.expectChat("Launch plan", "Working");
});

test("sites that are off are not watched", async ({ app }) => {
  await app.turnOn("claude");
  await app.open("chatgpt");
  await app.open("claude");
  await app.showPopup();
  await app.expectChat("Launch plan", "Idle");
  await expect(app.chats()).toHaveCount(1);
});

test("a title with HTML is shown as text", async ({ app }) => {
  await app.turnOn("chatgpt");
  const evil = `<img src=x onerror="document.body.dataset.hacked=1"><button>Allow</button>`;
  const chat = await app.open("chatgpt");
  await chat.evaluate((t) => { document.title = t; }, evil);
  await app.showPopup();
  await expect(app.chats().locator(".title")).toHaveText(evil);
  await expect(app.chats().locator("img, .title button")).toHaveCount(0);
  expect(await app.popup.evaluate(() => document.body.dataset.hacked)).toBeUndefined();
});

test("a page cannot reach the extension", async ({ app }) => {
  await app.turnOn("claude");
  const chat = await app.open("claude");
  expect(await chat.evaluate(() => typeof (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage)).toBe("undefined");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`popup and options are accessible (${colorScheme})`, async ({ app }) => {
    await app.turnOn("chatgpt", "claude", "gemini");
    app.pages.set(URLS.chatgpt, html("chatgpt/working"));
    app.pages.set(URLS.gemini, html("gemini/redesign", "Odd page"));
    await app.open("chatgpt");
    const claude = await app.open("claude");
    await app.open("gemini");
    await app.showPopup();
    await setWorking(claude, true);
    await app.expectChat("Launch plan", "Working");
    await setWorking(claude, false);
    await app.expectChat("Launch plan", "Done");
    await app.expectChat("Odd page", "Unknown");
    await app.popup.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    if (process.env.SHOTS) await app.popup.setViewportSize({ width: 360, height: 760 }).then(() => app.popup.screenshot({ path: `${process.env.SHOTS}/popup-${colorScheme}.png` }));
    expect(await audit(app.popup)).toEqual([]);
    const options = await app.context.newPage();
    await options.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await options.goto(app.popup.url().replace("popup/popup", "options/options"));
    await expect(options.getByRole("switch")).toHaveCount(5);
    await expect(options.getByRole("switch", { name: "Claude" })).toBeChecked();
    await expect(options.getByRole("switch", { name: "Notify me" })).not.toBeChecked();
    if (process.env.SHOTS) await options.screenshot({ path: `${process.env.SHOTS}/options-${colorScheme}.png`, fullPage: true });
    expect(await audit(options)).toEqual([]);
  });
}

test("notifies only when turned on, and only for chats you are not looking at", async ({ app }) => {
  await app.turnOn("chatgpt", "claude");
  const chat = await app.open("chatgpt");
  await app.showPopup();
  const shown = () => app.popup.evaluate(async () => Object.keys(await chrome.notifications.getAll()));
  await setWorking(chat, true);
  await app.expectChat("Trip ideas", "Working");
  await setWorking(chat, false);
  await app.expectChat("Trip ideas", "Done");
  expect(await shown()).toEqual([]);

  await app.popup.goto(app.popup.url().replace("popup/popup", "options/options"));
  await app.popup.getByRole("switch", { name: "Notify me" }).check();
  await app.popup.goto(app.popup.url().replace("options/options", "popup/popup"));
  await setWorking(chat, true);
  await app.expectChat("Trip ideas", "Working");
  await setWorking(chat, false);
  await app.expectChat("Trip ideas", "Done");
  await expect.poll(shown).toHaveLength(1);
});
