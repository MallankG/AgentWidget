// What Codex really does with our kind of hooks. Results are written up in FINDINGS.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { codexHooks } from "../lib/codex.ts";
import { collect, load, save, shape, UPDATE } from "../lib/fixtures.ts";
import { HookHub } from "../lib/hook-hub.ts";
import { decide, runCodex, spacedHelper, stubbedCodex } from "../lib/run.ts";
import { writeJson } from "../lib/sandbox.ts";
import { CODEX_PROMPT, codexTouch, DONE } from "../lib/scripts.ts";
import { until } from "../lib/wait.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const r of open.splice(0)) await r.close(); });
const start = async (o: Parameters<typeof stubbedCodex>[0]) => { const r = await stubbedCodex(o); open.push(r); return r; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a: allow from the hook runs the command", async () => {
  const r = await start({ turns: [codexTouch()] });
  await r.prompt("make a file");
  (await r.hub.next("PermissionRequest")).answer(decide({ behavior: "allow" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});

test("a: deny from the hook blocks the command and the model gets the message", async () => {
  const r = await start({ turns: [codexTouch()] });
  await r.prompt("make a file");
  (await r.hub.next("PermissionRequest")).answer(decide({ behavior: "deny", message: "use mkdir please" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(false);
  expect(r.model.toolResults().join()).toContain("use mkdir please");
});

test("b: while the hook waits there is no terminal prompt; Esc kills the hook and fires Interrupt", async () => {
  const r = await start({ turns: [codexTouch()] });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see("Running hook");
  expect(r.tui.has(CODEX_PROMPT)).toBe(false);
  await r.tui.press(() => "\x1b", () => r.tui.has("Conversation interrupted"));
  await until("hook to end", () => hook.closedAt);
  await r.hub.next("Interrupt");
  expect(hook.notes).toEqual([]); // SIGKILL: it had no chance to say anything
  await until("hook process to be gone", () => !alive(hook.pid));
  expect(r.hub.names()).not.toContain("Stop");
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(false);
});

test.skipIf(process.platform === "win32")("b: closing the terminal sends no SessionEnd and leaves the hook running", async () => {
  const r = await start({ turns: [codexTouch()] });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see("Running hook");
  await r.tui.close();
  expect(alive(hook.pid)).toBe(true);
  // Quitting properly while the shared background server is in use sends none either.
  expect(r.hub.names()).not.toContain("SessionEnd");
});

test("b: SessionEnd fires on /quit only without the shared background server", async () => {
  for (const args of [[], ["--no-daemon"]]) {
    const r = await start({ turns: [[{ text: DONE }]], args });
    await r.prompt("hello there");
    await r.hub.next("Stop");
    await r.tui.see(DONE);
    await r.tui.press(() => "/quit", () => r.tui.has("/quit"));
    await r.tui.press(() => "\r", () => !!r.tui.exited);
    if (args.length) await r.hub.next("SessionEnd");
    else expect(r.hub.names()).not.toContain("SessionEnd");
  }
});

test("c: a hook that prints nothing leaves the normal prompt working", async () => {
  const r = await start({ turns: [codexTouch()], hold: () => false });
  await r.prompt("make a file");
  const hook = await r.hub.next("PermissionRequest");
  await r.tui.see(CODEX_PROMPT, 5000);
  console.log(`codex: prompt visible ${Date.now() - hook.at} ms after the hook ran`);
  await r.tui.press(() => "y", () => !r.tui.has(CODEX_PROMPT));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});

test("e: order and shape of events match the saved fixtures", async () => {
  const patch = "*** Begin Patch\n*** Add File: b.txt\n+hello\n*** End Patch\n";
  const r = await start({
    hold: () => false,
    args: ["--no-daemon"], // so that SessionEnd is seen too
    turns: [
      [{ tool: "exec_command", input: { cmd: "true" } }, { text: "ONE" }],
      codexTouch(),
      [{ custom: "apply_patch", input: patch }, { text: "THREE" }],
      codexTouch("c.txt"),
    ],
  });
  expect(r.hub.names()).toEqual([]); // open and ready, but no SessionStart until the first prompt
  await r.prompt("run the good one");
  await r.hub.next("Stop", 0);
  expect(r.hub.names()).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
  await r.prompt("create a file");
  await r.tui.see(CODEX_PROMPT);
  await r.tui.press(() => "y", () => !r.tui.has(CODEX_PROMPT));
  await r.hub.next("Stop", 1);
  expect(r.hub.names().slice(5)).toEqual(["UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "Stop"]);
  await r.prompt("patch a file");
  await r.hub.next("PermissionRequest", 1);
  await r.tui.see("Would you like to make the following edits?");
  await r.tui.press(() => "y", () => !r.tui.has("Would you like to make"));
  await r.hub.next("Stop", 2);
  expect(readFileSync(join(r.cwd, "b.txt"), "utf8")).toBe("hello\n");
  await r.prompt("create one more");
  await r.tui.see(CODEX_PROMPT);
  await r.tui.press(() => "\x1b", () => r.hub.names().includes("Interrupt"));
  await r.tui.press(() => "/quit", () => r.tui.has("/quit"));
  await r.tui.press(() => "\r", () => !!r.tui.exited);
  await r.hub.next("SessionEnd");
  for (const p of r.hub.calls.filter((c) => c.event === "PermissionRequest")) expect(p.payload.tool_use_id).toBeUndefined();

  const got = collect(r.hub.calls, r.sb);
  if (UPDATE) save("codex", got);
  for (const [name, payload] of Object.entries(got)) expect(shape(payload), name).toEqual(shape(load("codex", name)));
});

test("f: untrusted hooks never run, and the normal prompt works", async () => {
  const r = await start({ turns: [codexTouch()], trust: "none" });
  await r.prompt("make a file");
  await r.tui.see(CODEX_PROMPT);
  await r.tui.press(() => "y", () => !r.tui.has(CODEX_PROMPT));
  await r.tui.see(DONE);
  expect(r.hub.calls).toEqual([]);
});

test("f: trust given at start-up is remembered; the flag skips the review", async () => {
  const r = await start({ turns: [[{ text: DONE }]] });
  await r.tui.close();
  const before = r.hub.calls.length;
  const again = await runCodex({ turns: [[{ text: DONE }]], sb: r.sb, cwd: r.cwd, model: r.model, trust: "done" });
  open.unshift(again);
  await again.prompt("hello there");
  await again.tui.see(DONE);
  expect(r.hub.calls.length).toBeGreaterThan(before);

  const flagged = await start({ turns: [[{ text: DONE }]], trust: "flag" });
  await flagged.prompt("hello there");
  await flagged.hub.next("Stop");
  expect(flagged.tui.has("Hooks need review")).toBe(false);
});

test("g: a quoted helper path with spaces works", async () => {
  let hub!: HookHub;
  const r = await runCodex({ turns: [codexTouch()], setup: async (sb) => {
    hub = await new HookHub(sb.dir).start();
    writeJson(join(sb.codexDir, "hooks.json"), codexHooks(spacedHelper(sb.dir, hub.sock)));
  } });
  open.push(r, { close: () => hub.stop() });
  await r.prompt("make a file");
  (await hub.next("PermissionRequest")).answer(decide({ behavior: "allow" }));
  await r.tui.see(DONE);
  expect(existsSync(join(r.cwd, "made.txt"))).toBe(true);
});
