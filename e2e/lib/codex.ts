import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CODEX_KEY } from "./mock-openai.ts";
import { isolated, REPO, type Sandbox } from "./sandbox.ts";
import { Tui } from "./tui.ts";

export const CODEX_BIN = join(REPO, "node_modules/.bin", process.platform === "win32" ? "codex.cmd" : "codex");
export const CODEX_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "Stop", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd"];

export function prepareCodex(sb: Sandbox, projects: string[], url: string) {
  const q = JSON.stringify;
  writeFileSync(join(sb.codexDir, "config.toml"), `
model = "gpt-6-sol"
model_provider = "mock"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false

[analytics]
enabled = false

[model_providers.mock]
name = "mock"
base_url = ${q(url)}
env_key = "E2E_MOCK_KEY"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
${projects.map((p) => `\n[projects.${q(p)}]\ntrust_level = "trusted"\n`).join("")}`);
}

export function codexHooks(command: string, events = CODEX_EVENTS) {
  return { hooks: Object.fromEntries(events.map((e) => [e, [{ hooks: [{ type: "command", command, timeout: e === "SessionEnd" || e === "Interrupt" ? 3 : 600 }] }]])) };
}

export function startCodex(sb: Sandbox, opts: { cwd: string; args?: string[] }) {
  return new Tui(...isolated(CODEX_BIN, opts.args ?? []), { cwd: opts.cwd, env: { ...sb.env, E2E_MOCK_KEY: CODEX_KEY } });
}

/** Codex leaves a shared background server running after the terminal closes. Stop the sandbox's own. */
export function stopCodexDaemon(sb: Sandbox) {
  if (process.platform === "win32") {
    try {
      execFileSync(CODEX_BIN, ["app-server", "daemon", "stop"], { env: sb.env, stdio: "ignore", timeout: 20_000, shell: true });
    } catch { /* none running */ }
    return;
  }
  // A polite stop waits for open turns. The pattern only matches programs inside this sandbox.
  spawnSync("pkill", ["-9", "-f", `^${sb.codexDir}/packages/`]);
}
