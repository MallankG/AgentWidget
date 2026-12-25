// One CLI session wired to a mock model. Used by all tests.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHooks, prepareClaude, startClaude } from "./claude.ts";
import { codexHooks, prepareCodex, startCodex, stopCodexDaemon } from "./codex.ts";
import { HookHub } from "./hook-hub.ts";
import { MockAnthropic, type Turn } from "./mock-anthropic.ts";
import { MockOpenAI, type CodexTurn } from "./mock-openai.ts";
import { createSandbox, writeJson, type Sandbox } from "./sandbox.ts";
import type { Tui } from "./tui.ts";

export const STUB = join(import.meta.dirname, "stub-hook.mjs");
export const stubCommand = (sock: string, script = STUB) => `"${process.execPath}" "${script}" "${sock}"`;

export interface Run<M> {
  sb: Sandbox;
  cwd: string;
  tui: Tui;
  model: M;
  /** Type a prompt and send it. Returns once the model has been asked. */
  prompt(text: string): Promise<void>;
  close(): Promise<void>;
}

/** A second folder that is trusted from the start, for tests with two terminals. */
export const SECOND = "second project";

/** ui: accept the start-up review like a user. none: decline it. flag: skip it. done: trusted by an earlier run in this sandbox. */
export type CodexTrust = "ui" | "none" | "flag" | "done";

const READY_CLAUDE = /manual mode on|accept edits on|plan mode on|auto mode on/;
const READY_CODEX = /for shortcuts/;

export async function runClaude(o: { turns: Turn[]; sb?: Sandbox; cwd?: string; args?: string[]; mode?: string; setup?: (sb: Sandbox) => void | Promise<void> }): Promise<Run<MockAnthropic>> {
  const sb = o.sb ?? createSandbox();
  const cwd = o.cwd ?? sb.project();
  const model = await new MockAnthropic(o.turns).start();
  if (!o.sb) { prepareClaude(sb, [cwd, sb.project(SECOND)]); await o.setup?.(sb); }
  const tui = startClaude(sb, { cwd, url: model.url, args: ["--permission-mode", o.mode ?? "default", ...(o.args ?? [])] });
  await tui.see(READY_CLAUDE, 60_000);
  return { sb, cwd, tui, model, prompt: prompter(tui, model), close: () => finish(tui, model, o.sb ? undefined : sb) };
}

export async function runCodex(o: { turns: CodexTurn[]; sb?: Sandbox; model?: MockOpenAI; cwd?: string; args?: string[]; trust?: CodexTrust; setup?: (sb: Sandbox) => void | Promise<void> }): Promise<Run<MockOpenAI>> {
  const sb = o.sb ?? createSandbox();
  const cwd = o.cwd ?? sb.project();
  const model = o.model ?? await new MockOpenAI(o.turns).start();
  if (!o.sb) { prepareCodex(sb, [cwd, sb.project(SECOND)], model.url); await o.setup?.(sb); }
  const trust = o.trust ?? "ui";
  const tui = startCodex(sb, { cwd, args: [...(trust === "flag" ? ["--dangerously-bypass-hook-trust"] : []), ...(o.args ?? [])] });
  // The prompt box can flash up before the review dialog, so wait for the one we expect.
  if (trust === "ui" || trust === "none") {
    await tui.see("Hooks need review", 60_000);
    const n = trust === "ui" ? "2" : "3";
    // Keys sent before the dialog listens are dropped, so repeat until it has acted on them.
    await tui.press(() => (tui.has(`› ${n}.`) ? "\r" : n), () => !tui.has("Hooks need review"));
  }
  await tui.see(READY_CODEX, 60_000);
  return { sb, cwd, tui, model, prompt: prompter(tui, model), close: () => finish(tui, model, o.sb ? undefined : sb) };
}

function prompter(tui: Tui, model: MockAnthropic | MockOpenAI) {
  return async (text: string) => {
    const before = model.requests.length;
    await tui.press(() => text, () => tui.has(text.slice(0, 60)));
    // Codex takes an Enter that follows typing too closely for part of a paste.
    await tui.press(() => "\r", () => model.requests.length > before);
  };
}

async function finish(tui: Tui, model: MockAnthropic | MockOpenAI, sb?: Sandbox) {
  await tui.close();
  await model.stop();
  if (sb && model instanceof MockOpenAI) stopCodexDaemon(sb);
  sb?.cleanup();
  if (model.foreignLogins) throw new Error("a login other than the dummy key reached the mock server");
}

/** A CLI with the stub hook on every event. */
export async function stubbedClaude(o: { turns: Turn[]; hold?: HookHub["hold"]; mode?: string; args?: string[]; events?: string[] }) {
  let hub!: HookHub;
  const run = await runClaude({ ...o, setup: async (sb) => {
    hub = await new HookHub(sb.dir).start();
    if (o.hold) hub.hold = o.hold;
    writeJson(join(sb.claudeDir, "settings.json"), claudeHooks(stubCommand(hub.sock), o.events));
  } });
  hub.detail = () => run.tui.dump();
  return { ...run, hub, close: async () => { await run.close(); await hub.stop(); } };
}

export async function stubbedCodex(o: { turns: CodexTurn[]; hold?: HookHub["hold"]; trust?: CodexTrust; args?: string[] }) {
  let hub!: HookHub;
  const run = await runCodex({ ...o, setup: async (sb) => {
    hub = await new HookHub(sb.dir).start();
    if (o.hold) hub.hold = o.hold;
    writeJson(join(sb.codexDir, "hooks.json"), codexHooks(stubCommand(hub.sock)));
  } });
  hub.detail = () => run.tui.dump();
  return { ...run, hub, close: async () => { await run.close(); await hub.stop(); } };
}

export const decide = (decision: object) => ({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });

/** The stub behind a helper path with spaces and a quote, quoted the way our installer should. */
export function spacedHelper(dir: string, sock: string) {
  if (process.platform === "win32") return `"${process.execPath}" "${STUB}" "${sock}"`; // node lives in "Program Files"
  const folder = join(dir, "Agent Widget's (beta)");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "stub hook");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`);
  chmodSync(file, 0o755);
  return `"${file}" "${sock}"`;
}
