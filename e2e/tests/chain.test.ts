// The whole real chain, for both CLIs:
// settings written by our installer -> real CLI -> real agentwidget-hook -> real core -> scripted user.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { planTurn, type Turn } from "../lib/mock-anthropic.ts";
import type { CodexTurn } from "../lib/mock-openai.ts";
import { runClaude, runCodex, SECOND, type Run } from "../lib/run.ts";
import type { Sandbox } from "../lib/sandbox.ts";
import { CLAUDE_PROMPT, claudeAsk, claudeTouch, CODEX_PROMPT, codexTouch, DONE, QUESTION } from "../lib/scripts.ts";
import { until } from "../lib/wait.ts";
import { installHelper, Widget } from "../lib/widget.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Script = Turn[] | CodexTurn[];
interface Agent {
  name: string;
  kind: string;
  native: string;
  yes: string;
  touch(file?: string, done?: string): any;
  run(o: any): Promise<Run<any>>;
}
const claude: Agent = { name: "Claude Code", kind: "claude-code", native: CLAUDE_PROMPT, yes: "1", touch: claudeTouch, run: runClaude };
const codex: Agent = { name: "Codex", kind: "codex", native: CODEX_PROMPT, yes: "y", touch: codexTouch, run: runCodex };

/** Widget running and connected to the agent, then the CLI. */
async function start(agent: Agent, turns: Script, o: { mode?: string; codexHoldMs?: number; args?: string[] } = {}) {
  let widget!: Widget, helper!: string;
  const run = await agent.run({ turns, mode: o.mode, args: o.args, setup: async (sb: Sandbox) => {
    helper = installHelper(sb);
    widget = await Widget.start(sb, helper, o.codexHoldMs);
    cleanups.push(() => widget.kill());
    const setup = await widget.call("connect", { agent: agent.kind });
    expect(setup.status).toBe("connected");
    expect(setup.canAnswer).toBe(true);
  } });
  cleanups.push(() => run.close());
  const made = (file = "made.txt") => existsSync(join(run.cwd, file));
  const ask = () => widget.request(() => true, () => run.tui.dump());
  const pressYes = () => run.tui.press(() => agent.yes, () => !run.tui.has(agent.native));
  return { ...run, widget, helper, made, ask, pressYes };
}

describe.each([claude, codex])("$name", (agent) => {
  test("allow once runs the command, without touching the terminal", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    const q = await r.ask();
    expect(q).toMatchObject({ agent: agent.kind, body: { type: "command", command: "touch made.txt" }, isTest: false, capabilities: { approve: true, deny: true, denyWithNote: true } });
    expect(r.made()).toBe(false);
    await r.widget.answer(q, { type: "allow_once" });
    await r.tui.see(DONE);
    expect(r.made()).toBe(true);
    await r.widget.state("done");
    expect(r.widget.now.requests).toEqual([]);
    // The answer is used up.
    await expect(r.widget.answer(q, { type: "allow_once" })).rejects.toThrow("request_gone");
  });

  test("deny with a note stops the command and the model reads the note", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    await r.widget.answer(await r.ask(), { type: "deny", note: 'Use "mkdir" instead, café' });
    await r.tui.see(DONE);
    expect(r.made()).toBe(false);
    expect(r.model.toolResults().join().replaceAll("\\", "")).toContain('Use "mkdir" instead, café');
    await r.widget.state("done");
  });

  test("with the app closed, the normal prompt works", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.widget.quit();
    await r.prompt("make a file");
    await r.tui.see(agent.native);
    expect(r.made()).toBe(false);
    await r.pressYes();
    await r.tui.see(DONE);
    expect(r.made()).toBe(true);
  });

  test("when the app is killed while waiting, the normal prompt is usable", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    await r.ask();
    await r.widget.kill();
    await r.tui.see(agent.native);
    expect(r.made()).toBe(false); // never allowed by accident
    await r.pressYes();
    await r.tui.see(DONE);
    expect(r.made()).toBe(true);
  });

  test("answer in app hands over to the normal prompt", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    await r.widget.answer(await r.ask(), { type: "answer_in_app" });
    await r.widget.noRequests();
    await r.tui.see(agent.native);
    expect(r.widget.now.sessions[0].state).toBe("needs_you");
    expect(r.made()).toBe(false);
    await r.pressYes();
    await r.tui.see(DONE);
    expect(r.made()).toBe(true);
    await r.widget.state("done");
  });

  test("Do Not Disturb leaves everything to the normal prompt", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.widget.call("settings", { patch: { doNotDisturb: true } });
    await r.prompt("make a file");
    await r.tui.see(agent.native);
    await r.widget.state("needs_you");
    expect(r.widget.snapshots.every((s) => s.requests.length === 0)).toBe(true);
    await r.pressYes();
    await r.tui.see(DONE);
  });

  test("Esc in the terminal withdraws the request", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    const q = await r.ask();
    await r.tui.see(agent === claude ? agent.native : "Waiting for AgentWidget");
    await r.tui.press(() => "\x1b", () => r.widget.now.requests.length === 0);
    await r.widget.state("idle");
    await expect(r.widget.answer(q, { type: "allow_once" })).rejects.toThrow("request_gone");
    expect(r.made()).toBe(false);
  });

  test("states go idle, working, needs you, working, done, ended", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    const q = await r.ask();
    const { title, id } = r.widget.now.sessions[0];
    expect(title).toBe("demo project");
    expect(id.startsWith(`${agent.kind}:`)).toBe(true);
    await r.widget.answer(q, { type: "allow_once" });
    await r.widget.state("done");
    await r.tui.see(DONE);
    await r.tui.press(() => "/quit", () => r.tui.has("/quit"));
    await r.tui.press(() => "\r", () => !!r.tui.exited);
    await r.widget.noSessions(60_000);
    expect(r.widget.history(id)).toEqual(["none", "idle", "working", "needs_you", "working", "done", "none"]);
  });

  test("a killed CLI takes its request and session with it", async () => {
    const r = await start(agent, [agent.touch()]);
    await r.prompt("make a file");
    const q = await r.ask();
    process.kill(r.tui.pid, "SIGKILL");
    await r.widget.noRequests();
    await r.widget.noSessions(60_000);
    await expect(r.widget.answer(q, { type: "allow_once" })).rejects.toThrow("request_gone");
    expect(r.made()).toBe(false);
  });

  test("two sessions at once each get their own answer", async () => {
    const files = agent.touch("a.txt");
    // Codex terminals share one background server and so one mock model, which tells them apart by the prompt.
    if (agent === codex) files[0] = (body: any) => agent.touch(JSON.stringify(body.input).includes("the second file") ? "b.txt" : "a.txt")[0];
    const a = await start(agent, [files]);
    const cwd = a.sb.project(SECOND);
    const b = await agent.run({ turns: [agent.touch("b.txt")], sb: a.sb, cwd, trust: "done", ...(agent === codex ? { model: a.model } : {}) });
    cleanups.push(() => b.close());
    await a.prompt("make the first file");
    await b.prompt("make the second file");
    const qa = await a.widget.request((q) => q.body.command === "touch a.txt");
    const qb = await a.widget.request((q) => q.body.command === "touch b.txt");
    expect(qa.sessionId).not.toBe(qb.sessionId);
    // Newest first, with opposite answers.
    await a.widget.answer(qb, { type: "deny", note: "not here" });
    await b.tui.see(DONE);
    expect(a.widget.now.requests.map((q) => q.id)).toEqual([qa.id]);
    expect(a.made("a.txt")).toBe(false);
    await a.widget.answer(qa, { type: "allow_once" });
    await a.tui.see(DONE);
    expect(a.made("a.txt")).toBe(true);
    expect(existsSync(join(cwd, "b.txt"))).toBe(false);
    expect(b.model.requests.some((q: any) => JSON.stringify(q).includes("not here"))).toBe(true);
    expect(a.widget.now.sessions.map((s) => s.title).sort()).toEqual(["demo project", "second project"]);
  });

  test("disconnecting puts the settings file back and silences the agent", async () => {
    const r = await start(agent, [agent.touch()]);
    const setup = await r.widget.call("disconnect", { agent: agent.kind });
    expect(setup.status).toBe("not_connected");
    const file = join(agent === claude ? r.sb.claudeDir : r.sb.codexDir, agent === claude ? "settings.json" : "hooks.json");
    if (existsSync(file)) expect(readFileSync(file, "utf8")).not.toContain("agentwidget-hook");
  });
});

describe("Claude Code only", () => {
  test("answered in the terminal first: the request is withdrawn", async () => {
    const r = await start(claude, [claudeTouch()]);
    await r.prompt("make a file");
    const q = await r.ask();
    await r.tui.see(CLAUDE_PROMPT);
    await r.pressYes();
    await r.widget.noRequests();
    await expect(r.widget.answer(q, { type: "deny", note: "too late" })).rejects.toThrow("request_gone");
    await r.tui.see(DONE);
    expect(r.made()).toBe(true);
    await r.widget.state("done");
  });

  test("a question is answered with a choice", async () => {
    const r = await start(claude, [claudeAsk()]);
    await r.prompt("ask me");
    const q = await r.ask();
    expect(q.body).toEqual({ type: "questions", questions: QUESTION.questions });
    await r.widget.answer(q, { type: "questions", answers: [{ question: "Which color?", answers: ["Blue"] }] });
    await r.tui.see(DONE);
    expect(r.model.toolResults().join()).toContain('"Which color?"="Blue"');
  });

  test("a plan is shown in full and approved", async () => {
    const plan = "# My plan\n1. do it";
    const r = await start(claude, [planTurn(plan)], { mode: "plan" });
    await r.prompt("plan it");
    const q = await r.ask();
    expect(q.body).toEqual({ type: "plan", plan });
    await r.widget.answer(q, { type: "allow_once" });
    await r.tui.see(DONE);
    expect(r.model.toolResults().join()).toContain("User has approved your plan");
  });
});

describe("Codex only", () => {
  test("a patch is shown and approved", async () => {
    const patch = "*** Begin Patch\n*** Add File: b.txt\n+hello\n*** End Patch";
    const r = await start(codex, [[{ custom: "apply_patch", input: patch }, { text: DONE }]]);
    await r.prompt("patch a file");
    const q = await r.ask();
    expect(q.body).toMatchObject({ type: "patch", patch });
    await r.widget.answer(q, { type: "allow_once" });
    await r.tui.see(DONE);
    expect(readFileSync(join(r.cwd, "b.txt"), "utf8")).toBe("hello\n");
  });

  test("after the hold time Codex shows its own prompt and the widget points to it", async () => {
    const r = await start(codex, [codexTouch()], { codexHoldMs: 2000 });
    await r.prompt("make a file");
    await r.ask();
    await r.tui.see(CODEX_PROMPT);
    await r.widget.request((q) => q.body.type === "notice");
    expect(r.made()).toBe(false);
    await r.pressYes();
    await r.tui.see(DONE);
    await r.widget.noRequests();
    await r.widget.state("done");
  });

  test("closing one Codex terminal does not end another one's session", async () => {
    // Both terminals share one background server, which is a child of the first.
    const a = await start(codex, [[{ text: "FIRST" }], codexTouch()]);
    await a.prompt("hello from the first");
    await a.tui.see("FIRST");
    a.model.turns = [codexTouch()];
    const b = await runCodex({ turns: [], sb: a.sb, model: a.model, cwd: a.sb.project(SECOND), trust: "done" });
    cleanups.push(() => b.close());
    await b.prompt("make a file");
    const q = await a.widget.request();
    await a.tui.close();
    await until("the first session to end", () => !a.widget.now.sessions.some((s) => s.title === "demo project"), { timeout: 60_000, detail: a.widget.dump });
    expect(a.widget.now.sessions.map((s) => [s.title, s.state])).toEqual([["second project", "needs_you"]]);
    await a.widget.answer(q, { type: "allow_once" });
    await b.tui.see(DONE);
  });
});
