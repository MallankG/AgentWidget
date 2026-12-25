// Fake Anthropic Messages API. Never forwards anything.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { CLAUDE_KEY } from "./claude.ts";

export type Step = { text: string } | { tool: string; input: unknown };
/** A reply can also be computed from the request, e.g. to use the plan file path Claude Code chose. */
export type Turn = (Step | ((body: any) => Step))[];

/** The two calls a model makes to present a plan: write the plan file, then ExitPlanMode. */
export const planTurn = (plan: string, done = "ALL-DONE"): Turn => [
  (body) => {
    const path = /[^"\s\\]*\.claude\/plans\/[\w-]+\.md/.exec(JSON.stringify(body.messages) + JSON.stringify(body.system))?.[0];
    if (!path) return { text: "NO-PLAN-PATH" };
    return { tool: "Write", input: { file_path: path, content: plan } };
  },
  { tool: "ExitPlanMode", input: {} },
  { text: done },
];

export class MockAnthropic {
  private server!: Server;
  url = "";
  /** Every main-loop request body, in order. */
  requests: any[] = [];
  /** Requests to paths we do not serve. */
  other: string[] = [];
  /** Requests that carried anything but the dummy key. Must stay 0: it would mean a real login leaked in. */
  foreignLogins = 0;
  /** One entry per user prompt; each is the list of model replies for that turn. */
  turns: Turn[];
  constructor(turns: Turn[]) { this.turns = turns; }
  async start() {
    this.server = createServer((req, res) => {
      const bearer = req.headers.authorization;
      if ((bearer && bearer !== `Bearer ${CLAUDE_KEY}`) || (req.headers["x-api-key"] && req.headers["x-api-key"] !== CLAUDE_KEY)) {
        this.foreignLogins++;
        res.writeHead(401).end();
        return;
      }
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        if (req.method !== "POST" || !path.startsWith("/v1/messages")) {
          this.other.push(`${req.method} ${req.url}`);
          res.writeHead(404, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"not_found_error","message":"mock"}}');
          return;
        }
        if (path.endsWith("/count_tokens")) return void res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":10}');
        const body = JSON.parse(raw);
        const main = body.tools?.some((t: any) => t.name === "Bash");
        let step: Step = { text: "ok" };
        if (main) {
          this.requests.push(body);
          step = this.pick(body);
        }
        this.reply(res, body, step);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  /** Position is read from the history, so a retried request gets the same reply. */
  private pick(body: any): Step {
    const replies = body.messages.filter((m: any) => m.role === "assistant").length;
    const step = this.turns.flat()[replies] ?? { text: "SCRIPT-END" };
    return typeof step === "function" ? step(body) : step;
  }
  /** Text of every tool_result the model has been sent. */
  toolResults(): string[] {
    const last = this.requests.at(-1);
    if (!last) return [];
    return last.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
      .filter((b: any) => b.type === "tool_result")
      .map((b: any) => (typeof b.content === "string" ? b.content : JSON.stringify(b.content)));
  }
  private reply(res: any, body: any, step: Step) {
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    const isTool = "tool" in step;
    const block = isTool
      ? { type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name: step.tool, input: step.input }
      : { type: "text", text: step.text };
    const stop_reason = isTool ? "tool_use" : "end_turn";
    const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    const message = { id, type: "message", role: "assistant", model: body.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage };
    if (!body.stream) {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...message, content: [block], stop_reason }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message });
    send("content_block_start", { index: 0, content_block: isTool ? { ...block, input: {} } : { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: isTool ? { type: "input_json_delta", partial_json: JSON.stringify(step.input) } : { type: "text_delta", text: step.text } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
    send("message_stop", {});
    res.end();
  }
  async stop() { this.server.closeAllConnections(); await new Promise((r) => this.server.close(r)); }
}
