// Runs the real AgentWidget core through e2e/driver, and the real helper.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { NATIVE_HOST_NAME, type Session, type Snapshot } from "@agentwidget/protocol";
import { ID } from "./harness.ts";

export const REPO = join(import.meta.dirname, "../../..");
/** Our own by default, so another build in this repo never makes us wait or swaps the binaries. */
export const TARGET = process.env.CARGO_TARGET_DIR ?? join(import.meta.dirname, "../target");
const exe = process.platform === "win32" ? ".exe" : "";
const HELPER = join(TARGET, "debug", `agentwidget-hook${exe}`);
const DRIVER = join(TARGET, "debug", `aw-e2e-driver${exe}`);

/** The same manifest as crates/core/src/native_host.rs writes: the helper itself, no wrapper script. */
export function registerHelper(profile: string): void {
  const dir = join(profile, "NativeMessagingHosts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${NATIVE_HOST_NAME}.json`), JSON.stringify({
    name: NATIVE_HOST_NAME, description: "Shows browser chats in AgentWidget", path: HELPER, type: "stdio",
    allowed_origins: [`chrome-extension://${ID}/`],
  }));
}

export class Desktop {
  snapshot: Snapshot | null = null;
  #child: ChildProcess | null = null;
  #lastId = 0;
  readonly #waiting = new Map<number, (line: { ok?: unknown; error?: string }) => void>();
  readonly #env: NodeJS.ProcessEnv;

  /** HOME is replaced too, so nothing here can touch real settings. */
  constructor(home: string, appHome: string) {
    this.#env = { ...process.env, HOME: home, USERPROFILE: home, AGENTWIDGET_HOME: appHome };
  }

  async start(): Promise<void> {
    const child = spawn(DRIVER, [HELPER], { env: this.#env, stdio: ["pipe", "pipe", "inherit"] });
    this.#child = child;
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`the core stopped at once (${code})`)));
      createInterface({ input: child.stdout }).on("line", (text) => {
        const line = JSON.parse(text);
        if (line.fatal) reject(new Error(line.fatal));
        if (line.ready) resolve();
        if (line.snapshot) this.snapshot = line.snapshot;
        this.#waiting.get(line.id)?.(line);
      });
    });
  }

  /** Dies without a goodbye, as in a crash. */
  async kill(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    this.snapshot = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await gone;
  }

  async open(session: string): Promise<void> {
    const id = ++this.#lastId;
    const answer = new Promise<{ error?: string }>((resolve) => this.#waiting.set(id, resolve));
    this.#child!.stdin!.write(`${JSON.stringify({ id, cmd: "open", session })}\n`);
    const { error } = await answer;
    if (error) throw new Error(error);
  }

  chats(): Pick<Session, "id" | "title" | "state">[] {
    return (this.snapshot?.sessions ?? []).filter((s) => s.agent.endsWith("-web"))
      .map(({ id, title, state }) => ({ id, title, state })).sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Runs the helper as Claude Code does. `done` gives what it printed for the agent. */
  hook(event: object): { done: Promise<{ code: number | null; stdout: string }>; stop(): void } {
    const child = spawn(HELPER, ["hook", "--agent", "claude-code"], { env: this.#env, stdio: ["pipe", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (part) => { stdout += part; });
    const done = new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, stdout }));
    });
    child.stdin.end(JSON.stringify(event));
    return { done, stop: () => void child.kill() };
  }
}
