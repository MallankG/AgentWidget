// What Claude Code really does with our kind of hooks. Results are written up in FINDINGS.md.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { claudeHooks } from "../lib/claude.ts";
import { collect, load, save, shape, UPDATE } from "../lib/fixtures.ts";
import { HookHub } from "../lib/hook-hub.ts";
import { planTurn } from "../lib/mock-anthropic.ts";
import { decide, runClaude, spacedHelper, stubbedClaude } from "../lib/run.ts";
import { writeJson } from "../lib/sandbox.ts";
import { CLAUDE_PROMPT, claudeAsk, claudeTouch, DONE, QUESTION } from "../lib/scripts.ts";
import { until } from "../lib/wait.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const r of open.splice(0)) await r.close(); });
const start = async (o: Parameters<typeof stubbedClaude>[0]) => { const r = await stubbedClaude(o); open.push(r); return r; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a: allow from the hook runs the command", async () => {
  const r = await start({ turns: [claudeTouch()] });
  await r.prompt("make a file");
  (await r.hub.next("PermissionRequest")).answer(decide({ behavior: "allow" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});

test("a: deny from the hook blocks the command and the model gets the message", async () => {
  const r = await start({ turns: [claudeTouch()] });
  await r.prompt("make a file");
  (await r.hub.next("PermissionRequest")).answer(decide({ behavior: "deny", message: "use mkdir please" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(false);
  expect(r.model.toolResults()).toEqual(["use mkdir please"]);
  await r.hub.next("Stop");
  expect(r.hub.names()).not.toContain("PostToolUse");
});

test("b: the terminal prompt shows while the hook waits; Yes there leaves the hook running and ignores its late answer", async () => {
  const r = await start({ turns: [claudeTouch()] });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see(CLAUDE_PROMPT);
  expect(hook.closedAt).toBeUndefined();
  await r.tui.press(() => "1", () => !r.tui.has(CLAUDE_PROMPT));
  await r.hub.next("PostToolUse");
  await r.hub.next("Stop");
  expect(hook.closedAt).toBeUndefined();
  expect(hook.notes).toEqual([]);
  expect(alive(hook.pid)).toBe(true);
  hook.answer(decide({ behavior: "deny", message: "LATE" }));
  await until("hook to exit", () => hook.closedAt);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
  expect(r.model.toolResults().join()).not.toContain("LATE");
});

test("b: Esc in the terminal stops the hook with SIGTERM and fires Interrupt", async () => {
  const r = await start({ turns: [claudeTouch()] });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see(CLAUDE_PROMPT);
  await r.tui.press(() => "\x1b", () => !r.tui.has(CLAUDE_PROMPT));
  await until("hook to end", () => hook.closedAt);
  await r.hub.next("Interrupt");
  if (process.platform !== "win32") expect(hook.notes).toEqual(["SIGTERM"]);
  expect(r.hub.names()).not.toContain("Stop");
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(false);
});

test.skipIf(process.platform === "win32")("b: a killed CLI sends no SessionEnd and leaves the hook running", async () => {
  const r = await start({ turns: [claudeTouch()] });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see(CLAUDE_PROMPT);
  process.kill(r.tui.pid, "SIGKILL");
  await until("CLI to exit", () => r.tui.exited);
  expect(alive(hook.pid)).toBe(true);
  expect(r.hub.names()).not.toContain("SessionEnd");
});

test("c: a hook that prints nothing leaves the normal prompt working", async () => {
  const r = await start({ turns: [claudeTouch()], hold: () => false });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see(CLAUDE_PROMPT, 5000);
  console.log(`claude: prompt visible ${Date.now() - hook.at} ms after the hook ran`);
  await r.tui.press(() => "1", () => !r.tui.has(CLAUDE_PROMPT));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});

test("d: a question is answered through PermissionRequest updatedInput", async () => {
  const r = await start({ turns: [claudeAsk()] });
  await r.prompt("ask me");
  const hook = await r.hub.next("PermissionRequest");
  expect(hook.payload.tool_name).toBe("AskUserQuestion");
  expect(hook.payload.tool_input.questions).toMatchObject(QUESTION.questions);
  await r.tui.see("Which color?");
  hook.answer(decide({ behavior: "allow", updatedInput: { ...hook.payload.tool_input, answers: { "Which color?": "Blue" } } }));
  await r.tui.see(DONE);
  expect(r.model.toolResults().join()).toContain('"Which color?"="Blue"');
});

test("d: a plan is approved through PermissionRequest updatedInput", async () => {
  const r = await start({ mode: "plan", turns: [planTurn("# My plan\n1. do it")] });
  await r.prompt("plan it");
  const hook = await r.hub.next("PermissionRequest");
  expect(hook.payload.tool_name).toBe("ExitPlanMode");
  expect(hook.payload.tool_input.plan).toBe("# My plan\n1. do it");
  hook.answer(decide({ behavior: "allow", updatedInput: hook.payload.tool_input }));
  await r.tui.see(DONE);
  expect(r.model.toolResults().join()).toContain("User has approved your plan");
  await r.tui.see("manual mode on");
  await r.hub.next("Stop");
  const plan = Object.entries(collect(r.hub.calls, r.sb)).filter(([name]) => name.endsWith("ExitPlanMode"));
  expect(plan.map(([name]) => name)).toEqual(["PreToolUse.ExitPlanMode", "PermissionRequest.ExitPlanMode", "PostToolUse.ExitPlanMode"]);
  if (UPDATE) save("claude", Object.fromEntries(plan));
  for (const [name, payload] of plan) expect(shape(payload), name).toEqual(shape(load("claude", name)));
});

test("d: a plan is refused with a note and plan mode stays on", async () => {
  const r = await start({ mode: "plan", turns: [planTurn("# My plan\n1. do it")] });
  await r.prompt("plan it");
  (await r.hub.next("PermissionRequest")).answer(decide({ behavior: "deny", message: "smaller plan" }));
  await r.tui.see(DONE);
  expect(r.model.toolResults().at(-1)).toBe("smaller plan");
  await r.tui.see("plan mode on");
});

test("e: order and shape of events match the saved fixtures", async () => {
  const r = await start({
    hold: () => false,
    args: ["--allowedTools", "Bash(true)", "Bash(false)"],
    turns: [
      [{ tool: "Bash", input: { command: "true", description: "Works" } }, { text: "ONE" }],
      [{ tool: "Bash", input: { command: "false", description: "Fails" } }, { text: "TWO" }],
      [{ tool: "Bash", input: { command: "touch a.txt", description: "Create a file" } }, { text: "x" }],
      [{ tool: "Write", input: { file_path: "b.txt", content: "hello\n" } }, { text: "x" }],
      claudeAsk(),
    ],
  });
  // File tools want absolute paths.
  (r.model.turns[3][0] as any).input.file_path = join(r.cwd, "b.txt");
  await r.prompt("run the good one");
  await r.hub.next("Stop", 0);
  expect(r.hub.names()).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
  await r.prompt("run the bad one");
  await r.hub.next("Stop", 1);
  expect(r.hub.names().slice(5)).toEqual(["UserPromptSubmit", "PreToolUse", "PostToolUseFailure", "Stop"]);
  // An interrupted turn leaves no reply of its own in the history, so the script moves on by itself.
  await r.prompt("create a file");
  await r.hub.next("PermissionRequest", 0);
  await r.tui.see(CLAUDE_PROMPT);
  await r.tui.press(() => "1", () => !r.tui.has(CLAUDE_PROMPT));
  await r.hub.next("Stop", 2);
  await r.prompt("write another file");
  await r.hub.next("PermissionRequest", 1);
  await r.tui.see("Do you want to create");
  await r.tui.press(() => "1", () => !r.tui.has("Do you want to create"));
  await r.hub.next("Stop", 3);
  await r.prompt("now ask something");
  await r.hub.next("PermissionRequest", 2);
  await r.tui.see("Which color?");
  await r.tui.press(() => "\x1b", () => r.hub.names().includes("Interrupt"));
  await r.tui.close();
  await r.hub.next("SessionEnd");

  // PermissionRequest carries no tool_use_id; the PreToolUse before it does, for the same input.
  const pre = r.hub.calls.filter((c) => c.event === "PreToolUse");
  for (const p of r.hub.calls.filter((c) => c.event === "PermissionRequest")) {
    expect(p.payload.tool_use_id).toBeUndefined();
    expect(pre.some((c) => c.payload.tool_use_id && c.payload.tool_name === p.payload.tool_name && JSON.stringify(c.payload.tool_input) === JSON.stringify(p.payload.tool_input))).toBe(true);
  }
  const got = collect(r.hub.calls, r.sb);
  if (UPDATE) save("claude", got);
  for (const [name, payload] of Object.entries(got)) expect(shape(payload), name).toEqual(shape(load("claude", name)));
});

test("g: a quoted helper path with spaces works", async () => {
  let hub!: HookHub;
  const r = await runClaude({ turns: [claudeTouch()], setup: async (sb) => {
    hub = await new HookHub(sb.dir).start();
    writeJson(join(sb.claudeDir, "settings.json"), claudeHooks(spacedHelper(sb.dir, hub.sock)));
  } });
  open.push(r, { close: () => hub.stop() });
  await r.prompt("make a file");
  (await hub.next("PermissionRequest")).answer(decide({ behavior: "allow" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});
