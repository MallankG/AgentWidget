// The real AgentWidget core in its own process, without windows.
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { DRIVER, HELPER } from "./build.ts";
import type { Sandbox } from "./sandbox.ts";
import { until } from "./wait.ts";

export interface Request { id: string; sessionId: string; agent: string; body: any; capabilities: any; risks: string[]; isTest: boolean }
export interface Session { id: string; agent: string; title: string; state: string; step: string | null; cwd: string | null }
export interface Snapshot { revision: number; sessions: Session[]; requests: Request[] }

/** Install the helper where a real app would: a folder with spaces in its name. */
export function installHelper(sb: Sandbox) {
  const dir = join(sb.dir, "Agent Widget");
  mkdirSync(dir, { recursive: true });
  const to = join(dir, basename(HELPER));
  copyFileSync(HELPER, to);
  return to;
}

export class Widget {
  private proc!: ChildProcess;
  private waiting = new Map<number, (m: any) => void>();
  private next = 1;
  private fatal?: string;
  private ready = false;
  private stderr = "";
  /** Every snapshot, in order. */
  snapshots: Snapshot[] = [];
  opened: any[] = [];
  exited = false;

  static async start(sb: Sandbox, helper: string, codexHoldMs?: number) {
    const w = new Widget();
    w.proc = spawn(DRIVER, [helper, ...(codexHoldMs ? [String(codexHoldMs)] : [])], { env: sb.env, stdio: ["pipe", "pipe", "pipe"] });
    w.proc.on("exit", () => { w.exited = true; for (const f of w.waiting.values()) f({ error: "driver exited" }); });
    w.proc.stderr!.on("data", (d) => { w.stderr += d; });
    createInterface({ input: w.proc.stdout! }).on("line", (l) => {
      const m = JSON.parse(l);
      if (m.snapshot) w.snapshots.push(m.snapshot);
      else if (m.opened) w.opened.push(m.opened);
      else if (m.ready) w.ready = true;
      else if (m.fatal) w.fatal = m.fatal;
      else { w.waiting.get(m.id)?.(m); w.waiting.delete(m.id); }
    });
    await until("widget core to start", () => {
      if (w.fatal || w.exited) throw new Error(w.fatal ?? w.stderr);
      return w.ready && w.now;
    });
    return w;
  }
  async call(cmd: string, args: object = {}): Promise<any> {
    const id = this.next++;
    const m = await new Promise<any>((r) => { this.waiting.set(id, r); this.proc.stdin!.write(JSON.stringify({ id, cmd, ...args }) + "\n"); });
    if (m.error !== undefined) throw new Error(m.error);
    return m.ok;
  }
  answer(request: Request | string, answer: object) {
    return this.call("answer", { request: typeof request === "string" ? request : request.id, answer });
  }
  get now() { return this.snapshots.at(-1)!; }
  dump = () => `widget now: ${JSON.stringify(this.now, null, 1)}\n${this.stderr}`;
  request(match: (r: Request) => boolean = () => true, detail?: () => string) {
    return until("a request in the widget", () => this.now.requests.find(match), { detail: () => `${this.dump()}\n${detail?.() ?? ""}` });
  }
  noRequests() { return until("no requests in the widget", () => this.now.requests.length === 0, { detail: this.dump }); }
  state(state: string, match: (s: Session) => boolean = () => true, timeout?: number) {
    return until(`session state ${state}`, () => this.now.sessions.find((s) => s.state === state && match(s)), { detail: this.dump, timeout });
  }
  noSessions(timeout?: number) { return until("no sessions in the widget", () => this.now.sessions.length === 0, { detail: this.dump, timeout }); }
  /** States one session went through, without repeats. */
  history(id?: string): string[] {
    const out: string[] = [];
    for (const s of this.snapshots) {
      const state = s.sessions.find((x) => !id || x.id === id)?.state ?? "none";
      if (out.at(-1) !== state) out.push(state);
    }
    return out;
  }
  /** Like quitting the app. */
  async quit() { if (!this.exited) { this.proc.stdin!.end(); await until("widget to exit", () => this.exited); } }
  /** Like a crash. */
  async kill() { if (!this.exited) { this.proc.kill("SIGKILL"); await until("widget to exit", () => this.exited); } }
}
