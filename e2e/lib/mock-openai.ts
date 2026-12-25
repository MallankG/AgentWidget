// Fake OpenAI Responses API for a Codex custom model provider. Never forwards anything.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type CodexStep = { text: string } | { tool: string; input: unknown } | { custom: string; input: string };
/** A reply can also be computed from the request. */
export type CodexTurn = (CodexStep | ((body: any) => CodexStep))[];
export const CODEX_KEY = "e2e-dummy-key-not-real";

export class MockOpenAI {
  private server!: Server;
  url = "";
  requests: any[] = [];
  other: string[] = [];
  /** Background requests answered with a fixed text. */
  side = 0;
  /** Requests that carried anything but the dummy key. Must stay 0. */
  foreignLogins = 0;
  turns: CodexTurn[];
  constructor(turns: CodexTurn[]) { this.turns = turns; }
  async start() {
    this.server = createServer((req, res) => {
      const auth = req.headers.authorization;
      if (auth && auth !== `Bearer ${CODEX_KEY}`) { this.foreignLogins++; res.writeHead(401).end(); return; }
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        if (req.method !== "POST" || path !== "/v1/responses") {
          this.other.push(`${req.method} ${req.url}`);
          res.writeHead(404, { "content-type": "application/json" }).end('{"error":{"message":"mock"}}');
          return;
        }
        const body = JSON.parse(raw);
        // Codex also asks for a chat title in the background. That is not part of the script.
        if (raw.includes("Do not answer the request.")) { this.side++; return this.reply(res, { text: "Title" }); }
        this.requests.push(body);
        this.reply(res, this.pick(body));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
    return this;
  }
  /** Position is read from the history, so a retried request gets the same reply. */
  private pick(body: any): CodexStep {
    const replies = body.input.filter((i: any) => i.type === "function_call" || i.type === "custom_tool_call" || (i.type === "message" && i.role === "assistant")).length;
    const step = this.turns.flat()[replies] ?? { text: "SCRIPT-END" };
    return typeof step === "function" ? step(body) : step;
  }
  /** Output of every tool call the model has been sent. */
  toolResults(): string[] {
    return (this.requests.at(-1)?.input ?? [])
      .filter((i: any) => i.type === "function_call_output" || i.type === "custom_tool_call_output")
      .map((i: any) => (typeof i.output === "string" ? i.output : JSON.stringify(i.output)));
  }
  private reply(res: any, step: CodexStep) {
    const rid = () => Math.random().toString(36).slice(2);
    const item =
      "text" in step ? { type: "message", id: `msg_${rid()}`, role: "assistant", content: [{ type: "output_text", text: step.text, annotations: [] }] }
      : "custom" in step ? { type: "custom_tool_call", id: `ctc_${rid()}`, call_id: `call_${rid()}`, name: step.custom, input: step.input }
      : { type: "function_call", id: `fc_${rid()}`, call_id: `call_${rid()}`, name: step.tool, arguments: JSON.stringify(step.input) };
    const response = { id: `resp_${rid()}`, object: "response", status: "in_progress", output: [] as unknown[] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("response.created", { response });
    send("response.output_item.added", { output_index: 0, item });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { ...response, status: "completed", output: [item], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } });
    res.end();
  }
  async stop() { this.server.closeAllConnections(); await new Promise((r) => this.server.close(r)); }
}
