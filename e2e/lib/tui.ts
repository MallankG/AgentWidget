// Drives a CLI in a real pseudo terminal and keeps a real terminal screen.
import * as pty from "node-pty";
import xterm from "@xterm/headless";
import { until } from "./wait.ts";

export class Tui {
  private term = new xterm.Terminal({ cols: 120, rows: 45, scrollback: 2000, allowProposedApi: true });
  private proc: pty.IPty;
  exited: { exitCode: number; signal?: number } | undefined;
  constructor(file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) {
    this.proc = pty.spawn(file, args, { ...opts, cols: 120, rows: 45, name: "xterm-256color" });
    this.proc.onData((d) => this.term.write(d));
    // Answers terminal queries (cursor position, device attributes) like a real terminal.
    this.term.onData((d) => { if (!this.exited) this.proc.write(d); });
    this.proc.onExit((e) => { this.exited = e; });
  }
  get pid() { return this.proc.pid; }
  screen(): string {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < this.term.rows; i++) out.push(b.getLine(b.baseY + i)?.translateToString(true) ?? "");
    return out.join("\n").trimEnd();
  }
  has(p: string | RegExp) { const s = this.screen(); return typeof p === "string" ? s.includes(p) : p.test(s); }
  see(p: string | RegExp, timeout?: number) {
    return until(`screen to show ${p}`, () => this.has(p), { timeout, detail: () => this.dump() });
  }
  gone(p: string | RegExp, timeout?: number) {
    return until(`screen to stop showing ${p}`, () => !this.has(p), { timeout, detail: () => this.dump() });
  }
  dump() { return `--- screen (${this.exited ? `exited ${JSON.stringify(this.exited)}` : "running"}) ---\n${this.screen()}\n---`; }
  key(s: string) { this.proc.write(s); }
  /** Send a key, and again each 1.5 s while it had no effect. */
  async press(key: () => string, done: () => boolean, timeout = 30_000) {
    let sentAt = 0;
    await until("key press to take effect", () => {
      if (done()) return true;
      if (Date.now() - sentAt > 1500) { this.key(key()); sentAt = Date.now(); }
      return false;
    }, { timeout, detail: () => this.dump() });
  }
  async close() {
    if (!this.exited) { try { this.proc.kill("SIGHUP"); } catch { /* gone */ } }
    try { await until("CLI to exit", () => this.exited, { timeout: 5000 }); }
    catch { try { this.proc.kill("SIGKILL"); } catch { /* gone */ } }
  }
}
