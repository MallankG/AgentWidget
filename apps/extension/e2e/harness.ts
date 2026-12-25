import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, chromium, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { NATIVE_HOST_NAME, type NativeIn, type NativeOut } from "@agentwidget/protocol";

const root = join(import.meta.dirname, "..");
export const ID = readFileSync(join(root, "EXTENSION_ID"), "utf8").trim();
export const URLS = {
  chatgpt: "https://chatgpt.com/c/1",
  claude: "https://claude.ai/chat/1",
  gemini: "https://gemini.google.com/app/1",
} as const;
export type SiteName = keyof typeof URLS;
const NAMES: Record<SiteName, string> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini" };

const fixture = (file: string): string => readFileSync(join(root, "test/fixtures", `${file}.html`), "utf8");

/** A fake desktop app helper, registered in this test's browser profile only. */
export class FakeHost {
  readonly #dir: string;
  readonly #registration: string;
  constructor(profile: string) {
    this.#dir = join(profile, "fake-host");
    this.#registration = join(profile, "NativeMessagingHosts", `${NATIVE_HOST_NAME}.json`);
    mkdirSync(this.#dir, { recursive: true });
    this.mode("ok");
  }
  install(): void {
    const run = join(this.#dir, "run.sh");
    writeFileSync(run, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "e2e/fake-host.mjs")}" "${this.#dir}" "$@"\n`);
    chmodSync(run, 0o755);
    mkdirSync(join(this.#registration, ".."), { recursive: true });
    writeFileSync(this.#registration, JSON.stringify({
      name: NATIVE_HOST_NAME, description: "test", path: run, type: "stdio", allowed_origins: [`chrome-extension://${ID}/`],
    }));
  }
  mode(mode: "ok" | "crash" | "closed" | "silent"): void { writeFileSync(join(this.#dir, "mode"), mode); }
  say(...messages: (NativeIn | object)[]): void {
    const tmp = join(this.#dir, "say.tmp");
    writeFileSync(tmp, JSON.stringify(messages));
    renameSync(tmp, join(this.#dir, "say.json"));
  }
  log(): { at: number; start?: number; origin?: string; got?: NativeOut }[] {
    const file = join(this.#dir, "log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  }
  starts() { return this.log().filter((l) => l.start !== undefined); }
  got(): NativeOut[] { return this.log().flatMap((l) => (l.got ? [l.got] : [])); }
  kill(): void { process.kill(this.starts().at(-1)!.start!, "SIGKILL"); }
}

export class App {
  /** Which page each address serves. Tests change it before a reload. */
  readonly pages = new Map<string, string>();
  popup!: Page;
  constructor(readonly context: BrowserContext, readonly host: FakeHost) {}

  async start(): Promise<void> {
    // Only these three hosts exist, and they are answered here. The address the browser and the
    // extension see is the real one, so the match patterns are really tested.
    await this.context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === "chrome-extension:") return route.continue();
      const site = (Object.keys(URLS) as SiteName[]).find((s) => new URL(URLS[s]).origin === url.origin);
      if (route.request().resourceType() !== "document") return route.abort();
      if (!site) return route.fulfill({ contentType: "text/html", body: "<title>Elsewhere</title>elsewhere" });
      await route.fulfill({ contentType: "text/html; charset=utf-8", body: this.pages.get(url.href) ?? fixture(`${site}/idle`) });
    });
    await this.worker();
    this.popup = this.context.pages()[0] ?? (await this.context.newPage());
    await this.popup.goto(`chrome-extension://${ID}/popup/popup.html`);
  }

  async worker(): Promise<Worker> {
    return this.context.serviceWorkers()[0] ?? (await this.context.waitForEvent("serviceworker"));
  }
  async turnOn(...sites: SiteName[]): Promise<void> {
    for (const site of sites) await this.popup.getByRole("switch", { name: NAMES[site] }).check();
    await expect.poll(() => this.registered()).toHaveLength(sites.length);
  }
  async turnOff(site: SiteName): Promise<void> {
    await this.popup.getByRole("switch", { name: NAMES[site] }).uncheck();
  }
  /** Content scripts the browser has on record. */
  async registered(): Promise<string[]> {
    return this.popup.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).sort());
  }
  async open(site: SiteName, url: string = URLS[site]): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(url);
    return page;
  }
  async showPopup(): Promise<void> { await this.popup.bringToFront(); }
  chats() { return this.popup.getByRole("region", { name: "Web chats" }).getByRole("listitem"); }
  chat(title: string) { return this.chats().filter({ hasText: title }); }
  async expectChat(title: string, state: string): Promise<void> {
    await expect(this.chat(title).locator(".state")).toHaveText(state);
  }
  badge(): Promise<string> { return this.popup.evaluate(() => chrome.action.getBadgeText({})); }
  activeUrl(): Promise<string | undefined> {
    return this.popup.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url);
  }
  /** By id: older versions of Chrome do not tell an extension the address of its own page. */
  popupIsActive(): Promise<boolean> {
    return this.popup.evaluate(async () => {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return active !== undefined && active.id === (await chrome.tabs.getCurrent())?.id;
    });
  }
  /** Stops the service worker the way the browser does when it is idle. */
  async stopWorker(): Promise<void> {
    const cdp = await this.context.newCDPSession(this.popup);
    const versions = new Promise<void>((resolve) => {
      cdp.on("ServiceWorker.workerVersionUpdated", (e) => {
        if (e.versions.some((v) => v.runningStatus === "stopped")) resolve();
      });
    });
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await versions;
    await cdp.detach();
  }
}

/** Swaps the page's button and reply markers, as each site does when a reply starts or ends. */
export async function setWorking(page: Page, working: boolean): Promise<void> {
  await page.evaluate((on) => {
    if (location.hostname === "chatgpt.com") {
      document.querySelector("form button:last-of-type")!.setAttribute("data-testid", on ? "stop-button" : "send-button");
    } else if (location.hostname === "claude.ai") {
      document.querySelector("fieldset button")!.setAttribute("data-testid", on ? "chat-input-stop" : "chat-input-send");
      [...document.querySelectorAll("[data-is-streaming]")].at(-1)!.setAttribute("data-is-streaming", String(on));
    } else {
      document.querySelector("mat-icon")!.setAttribute("fonticon", on ? "stop" : "arrow_upward");
    }
  }, working);
}

/** Accessibility problems on a page, as readable lines. */
export async function audit(target: Page): Promise<string[]> {
  // The cast is for types only: axe may resolve a newer playwright-core than the test runner does.
  const axe = new AxeBuilder({ page: target as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"] });
  // "Legacy" runs inside the page. The normal mode opens a helper tab, which extension pages refuse.
  const { violations } = await axe.setLegacyMode(true).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`);
}

export const page = (file: string, title?: string): string => {
  const html = fixture(file);
  return title === undefined ? html : html.replace(/<title>.*?<\/title>/, () => `<title>${title}</title>`);
};

export const test = base.extend<{ app: App; host: FakeHost; profile: string; extension: string; browserEnv: Record<string, string> }>({
  extension: [join(root, "dist-test"), { option: true }],
  /** Extra environment for the browser. The programs it starts inherit it. */
  browserEnv: async ({}, use) => { await use({}); },
  profile: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), "aw-ext-"));
    await use(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  },
  host: async ({ profile }, use) => { await use(new FakeHost(profile)); },
  app: async ({ profile, host, extension, browserEnv }, use) => {
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      env: { ...process.env, ...browserEnv },
      // Nothing may reach the network, not even an icon. Our pages are answered before the proxy.
      proxy: { server: "http://127.0.0.1:9" },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const app = new App(context, host);
    await app.start();
    await use(app);
    await context.close();
  },
});
export { expect };
