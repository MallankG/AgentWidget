// Starts the real app in a throwaway home, and plays the agents and the user around it.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject } from "vitest";
import { appBinary, REPO } from "./paths.ts";
import { sleep, until } from "./wait.ts";
import { WebDriver } from "./webdriver.ts";

export type Json = Record<string, any>;

export class Home {
  readonly dir = mkdtempSync(join(tmpdir(), "aw-app-"));
  readonly widget = join(this.dir, ".agentwidget");
  readonly helper = join(this.widget, "bin/agentwidget-hook");
  readonly claudeSettings = join(this.dir, ".claude/settings.json");
  readonly project = join(this.dir, "wayfare");

  constructor(settings: Json = { setupDone: true }) {
    for (const d of [this.widget, join(this.dir, ".claude"), join(this.dir, ".codex"), this.project]) mkdirSync(d, { recursive: true });
    writeFileSync(join(this.widget, "settings.json"), JSON.stringify(settings));
  }

  settings(): Json { return JSON.parse(readFileSync(join(this.widget, "settings.json"), "utf8")); }
  remove() { rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

/** Nothing from this machine that could point an app at real agents. */
function environment(home: Home, bus: string): NodeJS.ProcessEnv {
  const { PATH, LANG } = process.env;
  return {
    PATH, LANG, HOME: home.dir, AGENTWIDGET_HOME: home.widget, DISPLAY: inject("display"),
    DBUS_SESSION_BUS_ADDRESS: bus, XDG_RUNTIME_DIR: home.dir, GTK_A11Y: "none", NO_AT_BRIDGE: "1",
  };
}

const freePort = () => new Promise<number>((done, fail) => {
  const server = createServer().on("error", fail).listen(0, "127.0.0.1", () => {
    const { port } = server.address() as { port: number };
    server.close(() => done(port));
  });
});

export class Hook {
  readonly child: ChildProcess;
  readonly started = Date.now();
  stdout = "";
  code: number | null | undefined;
  private readonly finished: Promise<void>;

  constructor(home: Home, env: NodeJS.ProcessEnv, agent: string, event: Json) {
    this.child = spawn(home.helper, ["hook", "--agent", agent], { env, stdio: ["pipe", "pipe", "inherit"] });
    this.child.stdout!.on("data", (d) => { this.stdout += d; });
    this.finished = new Promise((done, fail) => {
      this.child.on("error", fail).on("close", (code) => { this.code = code; done(); });
    });
    this.child.stdin!.end(JSON.stringify(event));
  }

  /** Waits for the end. The exit code must be 0 whatever happens. */
  async output(ms = 10_000): Promise<string> {
    await Promise.race([this.finished, sleep(ms).then(() => { throw new Error(`the hook still waits after ${ms} ms`); })]);
    if (this.code !== 0) throw new Error(`the hook ended with ${this.code}`);
    return this.stdout;
  }

  async decision() { return JSON.parse(await this.output()).hookSpecificOutput as Json; }
}

export class App {
  readonly home: Home;
  readonly page: WebDriver;
  private readonly env: NodeJS.ProcessEnv;
  private readonly children: ChildProcess[];
  private readonly hooks: Hook[] = [];
  private sessions = 0;

  private constructor(home: Home, page: WebDriver, env: NodeJS.ProcessEnv, children: ChildProcess[]) {
    this.home = home; this.page = page; this.env = env; this.children = children;
  }

  static async start(home: Home): Promise<App> {
    const children: ChildProcess[] = [];
    try {
      const bus = spawn("dbus-daemon", ["--session", "--nofork", "--print-address"], { stdio: ["ignore", "pipe", "ignore"] });
      children.push(bus);
      const address = await new Promise<string>((done) => bus.stdout!.once("data", (d) => done(String(d).trim())));
      const env = environment(home, address);
      const [port, native] = [await freePort(), await freePort()];
      children.push(spawn("tauri-driver", ["--port", String(port), "--native-port", String(native)], {
        env: { ...env, PATH: `${env.PATH}:${process.env.HOME}/.cargo/bin` }, stdio: process.env.AW_VERBOSE ? "inherit" : "ignore", detached: true,
      }));
      const server = `http://127.0.0.1:${port}`;
      await until("tauri-driver", async () => (await fetch(`${server}/status`)).ok);
      const page = await WebDriver.start(server, appBinary());
      const app = new App(home, page, env, children);
      await page.window("index.html");
      await until("the page", () => page.run("return !!document.querySelector('.overlay')"));
      return app;
    } catch (cause) {
      stop(children);
      throw cause;
    }
  }

  /** Runs the real helper with an event recorded from the real agent. */
  hook(agent: "claude-code" | "codex", fixture: string, change: (event: Json) => void = () => {}): Hook {
    const folder = agent === "codex" ? "codex" : "claude";
    const event = JSON.parse(readFileSync(join(REPO, "e2e/fixtures", folder, `${fixture}.json`), "utf8")) as Json;
    event.session_id = `session-${++this.sessions}`;
    event.cwd = this.home.project;
    change(event);
    const hook = new Hook(this.home, this.env, agent, event);
    this.hooks.push(hook);
    return hook;
  }

  /** The app's own process. */
  get pid(): number {
    const pid = readdirSync("/proc").find((p) => {
      try {
        return /^\d+$/.test(p) && readlinkSync(`/proc/${p}/exe`) === appBinary()
          && readFileSync(`/proc/${p}/environ`, "utf8").includes(`AGENTWIDGET_HOME=${this.home.widget}\0`);
      } catch { return false; }
    });
    if (!pid) throw new Error("the app is not running");
    return Number(pid);
  }

  get running(): boolean { try { return this.pid > 0; } catch { return false; } }

  /** Starts the program once more, the way a second double click does. */
  async startAgain() {
    const second = spawn(appBinary(), { env: this.env, stdio: "ignore" });
    const code = await Promise.race([
      new Promise<number | null>((done) => second.on("close", done)),
      sleep(10_000).then(() => { second.kill("SIGKILL"); throw new Error("a second app keeps running"); }),
    ]);
    return code;
  }

  // ---- the X display: a real mouse and a real keyboard ---------------------

  x(...args: string[]): string {
    return execFileSync("xdotool", args, { env: { ...process.env, DISPLAY: this.env.DISPLAY! }, encoding: "utf8" }).trim();
  }

  private windowId(title: string) { return this.x("search", "--name", `^${title}$`).split("\n").at(-1)!; }

  /** The pets' window has no frame, so this is also where its page starts. */
  frame() {
    const out = this.x("getwindowgeometry", "--shell", this.windowId("AgentWidget pets"));
    const get = (key: string) => Number(out.match(new RegExp(`^${key}=(-?\\d+)$`, "m"))![1]);
    return { x: get("X"), y: get("Y"), width: get("WIDTH"), height: get("HEIGHT") };
  }

  /** Screen position of an element in the pets' window. */
  async onScreen(xpath: string) {
    const [inside, frame] = [await this.page.middle(xpath), this.frame()];
    return { x: Math.round(frame.x + inside.x), y: Math.round(frame.y + inside.y) };
  }

  /** Moves there, waits like a hand does, and clicks. */
  async mouseClick(at: { x: number; y: number }) {
    this.x("mousemove", String(at.x), String(at.y));
    await sleep(300);
    this.x("click", "1");
  }

  focused(): string {
    try { return this.x("getwindowfocus", "getwindowname"); } catch { return ""; }
  }

  screenshot(file: string) {
    execFileSync("import", ["-window", "root", file], { env: { ...process.env, DISPLAY: this.env.DISPLAY! } });
  }

  // ---- ending --------------------------------------------------------------

  kill() { process.kill(this.pid, "SIGKILL"); }

  async stop() {
    for (const hook of this.hooks) if (hook.code === undefined) hook.child.kill("SIGKILL");
    if (this.running) process.kill(this.pid, "SIGTERM");
    await until("the app to end", () => !this.running);
    stop(this.children);
  }
}

function stop(children: ChildProcess[]) {
  for (const child of children.toReversed()) {
    // tauri-driver has a WebKitWebDriver of its own.
    try { process.kill(child.spawnargs[0] === "tauri-driver" ? -child.pid! : child.pid!, "SIGKILL"); } catch { /* gone already */ }
  }
}
