// Stand-in for the widget: the stub hook script connects here, one socket per hook run.
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { until } from "./wait.ts";

export interface HookCall {
  event: string;
  payload: any;
  pid: number;
  argv: string[];
  at: number;
  /** Signals and stream changes the hook process noticed. */
  notes: string[];
  closedAt?: number;
  /** Finish the hook. `undefined` means print nothing. */
  answer(stdout?: unknown): void;
}

export class HookHub {
  calls: HookCall[] = [];
  /** Extra context for timeout messages. */
  detail?: () => string;
  sock: string;
  private server!: Server;
  private sockets = new Set<Socket>();
  /** Return true to keep the hook waiting until `answer` is called. */
  hold: (event: string, payload: any) => boolean = (e) => e === "PermissionRequest";
  constructor(dir: string) {
    this.sock = process.platform === "win32" ? `\\\\.\\pipe\\awstub-${process.pid}-${Math.random().toString(36).slice(2)}` : join(dir, "stub.sock");
  }
  async start() {
    this.server = createServer((s) => {
      this.sockets.add(s);
      let buf = "";
      let call: HookCall | undefined;
      s.setEncoding("utf8");
      s.on("error", () => {});
      s.on("close", () => { this.sockets.delete(s); if (call) call.closedAt = Date.now(); });
      s.on("data", (d) => {
        buf += d;
        for (let i; (i = buf.indexOf("\n")) >= 0; ) {
          const m = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          if (m.note) { call?.notes.push(m.note); continue; }
          const c: HookCall = {
            event: m.payload.hook_event_name, payload: m.payload, pid: m.pid, argv: m.argv, at: Date.now(), notes: [],
            answer: (stdout) => { if (!s.destroyed) s.write(JSON.stringify({ stdout }) + "\n"); },
          };
          call = c;
          this.calls.push(c);
          if (!this.hold(c.event, c.payload)) c.answer();
        }
      });
    });
    await new Promise<void>((r) => this.server.listen(this.sock, r));
    return this;
  }
  names() { return this.calls.map((c) => c.event); }
  next(event: string, n = 0, timeout = 30_000) {
    return until(`hook ${event} #${n}`, () => this.calls.filter((c) => c.event === event)[n], {
      timeout, detail: () => `seen: ${this.names().join(", ")}\n${this.detail?.() ?? ""}`,
    });
  }
  async stop() { for (const s of this.sockets) s.destroy(); await new Promise((r) => this.server.close(r)); }
}
