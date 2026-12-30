import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { App, Home, type Json } from "./lib/app.ts";
import { sleep, until } from "./lib/wait.ts";
import { button, justButton, type WebDriver } from "./lib/webdriver.ts";

const CARD = "//section[@data-request]";
const pet = (agent: string) => `//button[@data-agent="${agent}"]`;
const read = (path: string) => readFileSync(path, "utf8");
const setting = (label: string) => `//label[contains(@class, "setting")][span/span[.="${label}"]]//input`;

/** The bubble, with buttons that no longer ignore clicks. */
async function bubble(page: WebDriver) {
  await page.find(`${CARD}//div[@class="actions"]`);
}
const gone = (page: WebDriver) => until("the bubble to close", async () => (await page.count(CARD)) === 0);

/** One app for a group of tests. A failure leaves a picture of the screen. */
function withApp(home: () => Home) {
  const at: { app: App } = { app: undefined! };
  beforeAll(async () => { at.app = await App.start(home()); });
  afterEach(({ task }) => {
    if (task.result?.state === "fail") {
      mkdirSync(join(import.meta.dirname, "../test-results"), { recursive: true });
      try { at.app.screenshot(join(import.meta.dirname, "../test-results", `app-${task.name.replace(/\W+/g, "-")}.png`)); } catch { /* no display left */ }
    }
  });
  afterAll(async () => { const { app } = at; if (app) { await app.stop(); app.home.remove(); } });
  return at;
}

describe("answering", () => {
  const at = withApp(() => new Home());

  it("allows once with one real click, without taking the keyboard", async () => {
    const { app } = at;
    await app.page.invoke("open_panel", { page: "sessions" });
    await until("the panel to have the keyboard", () => app.focused() === "AgentWidget");
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    expect(await app.page.text(CARD)).toContain("touch a.txt");
    expect(app.focused()).toBe("AgentWidget");
    await app.mouseClick(await app.onScreen(button("Allow once")));
    expect(await hook.decision()).toEqual({ hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
    expect(app.focused()).toBe("AgentWidget");
    await gone(app.page);
  });

  it("denies with a note typed on a real keyboard", async () => {
    const { app } = at;
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    await app.mouseClick(await app.onScreen(button("Deny with note")));
    await until("the pets to have the keyboard", () => app.focused() === "AgentWidget pets");
    await until("the note box", () => app.page.run("return document.activeElement.tagName === 'TEXTAREA'"));
    app.x("type", "--delay", "20", "use pnpm");
    await until("the note", () => app.page.run("return document.activeElement.value === 'use pnpm'"));
    await app.mouseClick(await app.onScreen(button("Deny and send note")));
    expect((await hook.decision()).decision).toEqual({ behavior: "deny", message: "use pnpm" });
    await gone(app.page);
  });

  it("answers a question", async () => {
    const { app } = at;
    const hook = app.hook("claude-code", "PermissionRequest.AskUserQuestion");
    await bubble(app.page);
    await app.page.click(`${CARD}//label[contains(., "Blue")]/input`);
    await app.mouseClick(await app.onScreen(button("Send answer")));
    const { decision } = await hook.decision();
    expect(decision.behavior).toBe("allow");
    expect(decision.updatedInput.answers).toEqual({ "Which color?": "Blue" });
    await gone(app.page);
  });

  it("answers Codex, for a command and a patch", async () => {
    const { app } = at;
    for (const [fixture, shown] of [["PermissionRequest.Bash", "touch made.txt"], ["PermissionRequest.apply_patch", "+hello"]] as const) {
      const hook = app.hook("codex", fixture);
      await bubble(app.page);
      expect(await app.page.text(CARD)).toContain(shown);
      await app.mouseClick(await app.onScreen(button("Allow once")));
      expect((await hook.decision()).decision).toEqual({ behavior: "allow" });
      await gone(app.page);
    }
  });

  it("needs a full press and hold for a risky command", async () => {
    const { app } = at;
    const hook = app.hook("claude-code", "PermissionRequest.Bash", (e) => { e.tool_input = { command: "rm -rf build" }; });
    await bubble(app.page);
    const hold = await app.onScreen(button("Hold to allow once"));
    await app.mouseClick(hold);
    await sleep(1200);
    expect(hook.stdout).toBe("");
    const again = await app.onScreen(button("Hold to allow once"));
    app.x("mousemove", String(again.x), String(again.y));
    app.x("mousedown", "1");
    await sleep(1200);
    app.x("mouseup", "1");
    expect((await hook.decision()).decision).toEqual({ behavior: "allow" });
    await gone(app.page);
  });

  it("shows several waiting requests one at a time, oldest first", async () => {
    const { app } = at;
    const first = app.hook("claude-code", "PermissionRequest.Bash", (e) => { e.tool_input = { command: "echo first" }; });
    await bubble(app.page);
    const second = app.hook("codex", "PermissionRequest.Bash", (e) => { e.tool_input = { command: "echo second" }; });
    await app.page.find(`//*[@class="count"][.="1 of 2"]`);
    expect(await app.page.text(CARD)).toContain("echo first");
    await app.mouseClick(await app.onScreen(justButton("Deny")));
    expect((await first.decision()).decision.behavior).toBe("deny");
    await app.page.find(`${CARD}[contains(., "echo second")]//div[@class="actions"]`);
    expect(second.stdout).toBe("");
    await app.mouseClick(await app.onScreen(button("Allow once")));
    expect((await second.decision()).decision.behavior).toBe("allow");
    await gone(app.page);
  });

  it("drops the request when the agent gives up", async () => {
    const { app } = at;
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    hook.child.kill("SIGKILL");
    await gone(app.page);
  });

  it("stays silent in Do Not Disturb", async () => {
    const { app } = at;
    const waiting = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    expect(await app.page.invoke("update_settings", { patch: { doNotDisturb: true } })).toMatchObject({ ok: { doNotDisturb: true } });
    expect(await waiting.output()).toBe("");
    await gone(app.page); // the first bubble closes a moment after its agent has the answer
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    expect(await hook.output()).toBe("");
    expect(await app.page.count(CARD)).toBe(0);
    await app.page.invoke("update_settings", { patch: { doNotDisturb: false } });
  });

  it("still opens a bubble when the pets are hidden", async () => {
    const { app } = at;
    await app.page.find(pet("claude-code"));
    await app.page.invoke("update_settings", { patch: { petsVisible: false } });
    await until("the pets to hide", async () => (await app.page.count(pet("claude-code"))) === 0);
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    await app.mouseClick(await app.onScreen(button("Allow once")));
    expect((await hook.decision()).decision.behavior).toBe("allow");
    await gone(app.page);
    await app.page.invoke("update_settings", { patch: { petsVisible: true } });
    await app.page.find(pet("claude-code"));
  });

  it("lets the agent ask for itself when the app is killed, and hooks do nothing without the app", async () => {
    const { app } = at;
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await bubble(app.page);
    app.kill();
    expect(await hook.output(3000)).toBe("");
    await until("the app to end", () => !app.running);
    const late = app.hook("claude-code", "PermissionRequest.Bash");
    expect(await late.output(3000)).toBe("");
  });
});

describe("the pets' window", () => {
  const at = withApp(() => new Home());

  it("lets clicks through everywhere but on pets and bubbles", async () => {
    const { app } = at;
    await app.page.invoke("open_panel", { page: "settings" });
    await app.page.window("panel.html");
    await app.page.find(setting("Play a soft sound"));
    // Window managers disagree about frames, so let the page say where it is.
    await app.page.run("addEventListener('pointermove', (e) => { window.at = [e.screenX - e.clientX, e.screenY - e.clientY]; })");
    app.x("mousemove", "400", "400", "sleep", "0.2", "mousemove", "410", "410");
    const [left, top] = await until("the panel's place", () => app.page.run<[number, number] | null>("return window.at ?? null"));
    const toggle = await app.page.middle(setting("Play a soft sound"));
    const target = { x: Math.round(left + toggle.x), y: Math.round(top + toggle.y) };
    const pets = app.frame();
    // Only worth something if the see-through window really covers that switch.
    expect(target.x).toBeGreaterThan(pets.x);
    expect(target.y).toBeGreaterThan(pets.y);
    await app.mouseClick(target);
    await until("the sound setting", () => app.home.settings().sound === true);

    await app.page.window("index.html");
    await app.mouseClick(await app.onScreen(`//button[contains(@class, "pet-button")]`));
    await app.page.find(`//h2[.="No agents connected"]`);
  });

  it("can be dragged, stays on the screen, and goes back to the corner", async () => {
    const { app } = at;
    const corner = app.frame();
    expect(corner).toEqual({ x: 1280 - 420, y: 800 - 640, width: 420, height: 640 });
    const from = await app.onScreen(`//button[contains(@class, "pet-button")]`);
    const drag = async (dx: number, dy: number) => {
      app.x("mousemove", String(from.x), String(from.y));
      await sleep(300);
      app.x("mousedown", "1");
      // The window sticks to the mouse from the first few pixels on.
      app.x("mousemove", String(from.x - 8), String(from.y));
      await sleep(200);
      for (let i = 1; i <= 10; i++) { app.x("mousemove", String(from.x + (dx * i) / 10), String(from.y + (dy * i) / 10)); await sleep(30); }
      await sleep(200);
      app.x("mouseup", "1");
    };
    await drag(-300, -100);
    await until("the new position", () => app.home.settings().position);
    const { x, y } = app.frame();
    expect(app.home.settings().position).toEqual({ x, y });
    expect(Math.abs(x - (corner.x - 300))).toBeLessThan(12);
    expect(Math.abs(y - (corner.y - 100))).toBeLessThan(12);

    await app.page.invoke("update_settings", { patch: { position: null } });
    await until("the corner", () => app.frame().x === corner.x);
    expect(app.frame()).toEqual(corner);

    await drag(-1200, -50); // most of the window would be off the screen
    await until("the window to come back", () => app.frame().x === 0);
    await until("the saved position", () => app.home.settings().position?.x === 0);

    // WebKit never saw the button go up. The next click must still count.
    const open = `//h2[.="No agents connected"]`;
    const before = await app.page.count(open);
    await app.mouseClick(await app.onScreen(`//button[contains(@class, "pet-button")]`));
    await until("the click after a drag", async () => (await app.page.count(open)) !== before);
  });
});

describe("setup", () => {
  const mine = `{\n  "model": "opus",\n  "hooks": {\n    "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }]\n  }\n}\n`;
  const at = withApp(() => {
    const home = new Home({});
    writeFileSync(home.claudeSettings, mine);
    mkdirSync(join(home.dir, ".config/google-chrome"), { recursive: true });
    return home;
  });

  it("opens by itself on the first run and connects after showing the change", async () => {
    const { page, home } = at.app;
    await page.window("panel.html");
    expect(new URL(await page.address()).hash).toBe("#setup");
    await page.click(button("Connect Claude Code"));
    await page.find(`//h4[.="This will be added"]`);
    expect(read(home.claudeSettings)).toBe(mine);
    await page.click(button("Make this change"));
    await page.find(`//article[@data-agent="claude-code"]//p[contains(., "Connected")]`);
    const { model, hooks } = JSON.parse(read(home.claudeSettings)) as Json;
    expect(model).toBe("opus");
    expect(hooks.Stop[0].hooks[0].command).toBe("say done");
    expect(hooks.PermissionRequest[0].hooks[0].command).toContain(home.helper);
    await until("setup to be done", () => home.settings().setupDone);
  });

  it("proves the loop with a test request", async () => {
    const { page } = at.app;
    await page.window("panel.html");
    await page.click(button("Send test request"));
    await page.find(`//p[contains(., "Your pet is waving")]`);
    await page.window("index.html");
    await bubble(page);
    expect(await page.text(CARD)).toMatch(/Test/);
    await at.app.mouseClick(await at.app.onScreen(button("Allow once")));
    await page.window("panel.html");
    await page.find(`//p[contains(., "It works.")]`);
  });

  it("disconnects and leaves the file as it was", async () => {
    const { page, home } = at.app;
    await page.window("panel.html");
    await page.click(button("Disconnect Claude Code"));
    await page.find(`//h4[.="This will be removed"]`);
    await page.click(button("Remove it"));
    await page.find(`//article[@data-agent="claude-code"]//p[contains(., "Not connected")]`);
    expect(JSON.parse(read(home.claudeSettings))).toEqual(JSON.parse(mine));
  });

  it("tells Chrome about our helper, and only browsers that are there", () => {
    const { home } = at.app;
    const manifest = JSON.parse(read(join(home.dir, ".config/google-chrome/NativeMessagingHosts/com.agentwidget.host.json"))) as Json;
    const id = read(join(import.meta.dirname, "../../extension/EXTENSION_ID")).trim();
    expect(manifest).toMatchObject({ path: home.helper, allowed_origins: [`chrome-extension://${id}/`] });
    expect(existsSync(join(home.dir, ".config/microsoft-edge"))).toBe(false);
  });
});

describe("settings", () => {
  it("survive a restart, also a hard one", async () => {
    const home = new Home();
    try {
      let app = await App.start(home);
      const login = join(home.dir, ".config/autostart/AgentWidget.desktop");
      try {
        await app.page.invoke("open_panel", { page: "settings" });
        await app.page.window("panel.html");
        await app.page.click(setting("Do Not Disturb"));
        await app.page.click(setting("Open when I log in"));
        await until("the login item", () => existsSync(login));
        await app.page.click(setting("Hide from screen sharing"));
        await until("the settings file", () => home.settings().hideFromCapture === false);
        await app.page.window("index.html");
        await app.page.invoke("update_settings", { patch: { position: { x: 100, y: 50 } } });
        app.kill();
      } finally { await app.stop(); }

      app = await App.start(home);
      try {
        expect((await app.page.invoke("get_settings")).ok).toMatchObject({ doNotDisturb: true, launchAtLogin: true, hideFromCapture: false });
        expect(app.frame()).toMatchObject({ x: 100, y: 50 });
        expect(await app.hook("claude-code", "PermissionRequest.Bash").output()).toBe("");
        await app.page.invoke("update_settings", { patch: { launchAtLogin: false } });
        expect(existsSync(login)).toBe(false);
      } finally { await app.stop(); }
    } finally { home.remove(); }
  });
});

describe("one app at a time", () => {
  const at = withApp(() => new Home());

  it("a second start opens the first one's window and ends", async () => {
    const { app } = at;
    const { pid } = app;
    expect(await app.startAgain()).toBe(0);
    await until("the panel", () => app.focused() === "AgentWidget");
    expect(app.pid).toBe(pid);
    const hook = app.hook("claude-code", "PermissionRequest.Bash");
    await app.page.window("index.html");
    await bubble(app.page);
    await app.mouseClick(await app.onScreen(justButton("Deny")));
    expect((await hook.decision()).decision.behavior).toBe("deny");
  });
});

describe("limits", () => {
  const at = withApp(() => new Home());

  it("each window may only call what it needs", async () => {
    const { page } = at.app;
    const refused = async (command: string, args = {}) =>
      expect(JSON.stringify((await page.invoke(command, args)).error), command).toMatch(/not allowed/);
    await refused("connect_agent", { agent: "claude-code", previewHash: "x" });
    await refused("disconnect_agent", { agent: "claude-code", previewHash: "x" });
    await refused("plugin:autostart|enable");
    await refused("plugin:event|emit", { event: "snapshot", payload: {} });
    await refused("plugin:webview|create_webview_window", { options: { label: "x", url: "index.html" } });
    expect(await page.invoke("open_panel", { page: "x');alert(1)//" })).toMatchObject({ error: { code: "not_supported" } });
    expect(await page.invoke("answer_request", { requestId: "made-up", answer: { type: "allow_once" } })).toMatchObject({ error: { code: "request_gone" } });
    expect(await page.run("return typeof window.__TAURI__")).toBe("undefined");

    await page.invoke("open_panel", { page: "sessions" });
    await page.window("panel.html");
    await refused("set_hit_regions", { regions: [] });
    await refused("begin_text_input");
    await page.window("index.html");
  });

  it("pages stay on our own files and run no foreign script", async () => {
    const { page } = at.app;
    const before = await page.address();
    await page.run("location.href = 'http://127.0.0.1:9/'; window.open('http://127.0.0.1:9/');");
    await sleep(500);
    expect(await page.address()).toBe(before);
    expect(await page.run(`const s = document.createElement("script"); s.textContent = "window.injected = 1";
      document.body.append(s); return window.injected ?? null;`)).toBeNull();
    const blocked = await page.run<boolean>(`try { new Function("return 1")(); return false; } catch { return true; }`);
    expect(blocked).toBe(true);
  });

  it("the panel changes page without loading again", async () => {
    const { page } = at.app;
    await page.window("panel.html");
    await page.run("window.same = true");
    await page.window("index.html");
    await page.invoke("open_panel", { page: "setup" });
    await page.window("panel.html");
    await until("the setup page", async () => new URL(await page.address()).hash === "#setup");
    expect(await page.run("return window.same")).toBe(true);
  });
});
